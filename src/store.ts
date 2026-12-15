import { DatabaseSync } from "node:sqlite";
import type { Result } from "./checker";

export interface Monitor {
  id: number;
  name: string;
  url: string;
  intervalSeconds: number;
  createdAt: number;
}

export interface Check extends Result {
  id: number;
  monitorId: number;
  // Milliseconds since the epoch.
  at: number;
}

export class NotFoundError extends Error {}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS monitors (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    interval_seconds INTEGER NOT NULL CHECK (interval_seconds BETWEEN 30 AND 86400),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS checks (
    id INTEGER PRIMARY KEY,
    monitor_id INTEGER NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
    status INTEGER,
    ms INTEGER NOT NULL CHECK (ms >= 0),
    error TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS checks_by_monitor ON checks (monitor_id, at);
`;

const MONITOR_COLUMNS = "id, name, url, interval_seconds AS intervalSeconds, created_at AS createdAt";
const CHECK_COLUMNS = "id, monitor_id AS monitorId, at, ok, status, ms, error";

type CheckRow = Omit<Check, "ok"> & { ok: number };

// SQLite has no boolean type, so `ok` is stored as 0 or 1.
function toCheck(row: unknown): Check {
  const check = row as CheckRow;
  return { ...check, ok: check.ok === 1 };
}

// All database access.
export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  createMonitor(input: Pick<Monitor, "name" | "url" | "intervalSeconds">, now: number): Monitor {
    return this.db
      .prepare(
        `INSERT INTO monitors (name, url, interval_seconds, created_at) VALUES (?, ?, ?, ?) RETURNING ${MONITOR_COLUMNS}`,
      )
      .get(input.name, input.url, input.intervalSeconds, now) as unknown as Monitor;
  }

  listMonitors(): Monitor[] {
    return this.db.prepare(`SELECT ${MONITOR_COLUMNS} FROM monitors ORDER BY id`).all() as unknown as Monitor[];
  }

  countMonitors(): number {
    return (this.db.prepare("SELECT COUNT(*) AS count FROM monitors").get() as { count: number }).count;
  }

  getMonitor(id: number): Monitor {
    const monitor = this.db.prepare(`SELECT ${MONITOR_COLUMNS} FROM monitors WHERE id = ?`).get(id);
    if (!monitor) throw new NotFoundError("monitor not found");
    return monitor as unknown as Monitor;
  }

  // Deleting a monitor removes its history too (ON DELETE CASCADE).
  deleteMonitor(id: number): void {
    const removed = this.db.prepare("DELETE FROM monitors WHERE id = ?").run(id).changes;
    if (removed === 0) throw new NotFoundError("monitor not found");
  }

  // Monitors that have never been checked, or whose last check is at least one interval old.
  due(now: number): Monitor[] {
    return this.db
      .prepare(
        `SELECT ${MONITOR_COLUMNS} FROM monitors
         WHERE NOT EXISTS (
           SELECT 1 FROM checks WHERE checks.monitor_id = monitors.id AND checks.at + monitors.interval_seconds * 1000 > ?
         )
         ORDER BY id`,
      )
      .all(now) as unknown as Monitor[];
  }

  record(monitorId: number, at: number, result: Result): Check {
    this.getMonitor(monitorId);
    const row = this.db
      .prepare(
        `INSERT INTO checks (monitor_id, at, ok, status, ms, error) VALUES (?, ?, ?, ?, ?, ?) RETURNING ${CHECK_COLUMNS}`,
      )
      .get(monitorId, at, result.ok ? 1 : 0, result.status, result.ms, result.error);
    return toCheck(row);
  }

  // Oldest first, for statistics.
  checksSince(monitorId: number, since: number): Check[] {
    return this.db
      .prepare(`SELECT ${CHECK_COLUMNS} FROM checks WHERE monitor_id = ? AND at > ? ORDER BY at, id`)
      .all(monitorId, since)
      .map(toCheck);
  }

  // Newest first, for display.
  recent(monitorId: number, limit: number): Check[] {
    return this.db
      .prepare(`SELECT ${CHECK_COLUMNS} FROM checks WHERE monitor_id = ? ORDER BY at DESC, id DESC LIMIT ?`)
      .all(monitorId, limit)
      .map(toCheck);
  }

  // Drop history older than the cutoff. Returns how many rows went.
  prune(before: number): number {
    return Number(this.db.prepare("DELETE FROM checks WHERE at < ?").run(before).changes);
  }

  close(): void {
    this.db.close();
  }
}
