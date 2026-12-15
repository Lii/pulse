import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { checkTarget } from "./guard";
import type { Scheduler } from "./scheduler";
import { average, DAY, hourlyBuckets, percentile, uptime } from "./stats";
import { NotFoundError, type Monitor, type Store } from "./store";

const PAGE = new URL("../public/index.html", import.meta.url);
const MAX_BODY = 8 * 1024;
const MAX_MONITORS = 100;

export interface AppOptions {
  pageName?: string;
  // Allow monitors that point at localhost and private networks. Off by default.
  allowPrivate?: boolean;
  now?: () => number;
}

type Fields = Record<string, string>;

class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

class ValidationError extends Error {
  constructor(public readonly fields: Fields) {
    super("validation failed");
  }
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "x-content-type-options": "nosniff" });
  res.end(body);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, "application/json", JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new HttpError(413, "request body is too large");
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "body must be valid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "body must be a JSON object");
  return body as Record<string, unknown>;
}

function parseMonitor(body: Record<string, unknown>, allowPrivate: boolean): Pick<Monitor, "name" | "url" | "intervalSeconds"> {
  const fields: Fields = {};
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name === "") fields.name = "is required";
  else if (name.length > 80) fields.name = "must be at most 80 characters";

  let url = "";
  if (typeof body.url !== "string" || body.url.length > 2048) {
    fields.url = "is required";
  } else {
    try {
      url = checkTarget(body.url.trim(), allowPrivate);
    } catch (error) {
      fields.url = (error as Error).message;
    }
  }

  const intervalSeconds = body.intervalSeconds ?? 60;
  if (typeof intervalSeconds !== "number" || !Number.isInteger(intervalSeconds) || intervalSeconds < 30 || intervalSeconds > 86400) {
    fields.intervalSeconds = "must be a whole number of seconds from 30 to 86400";
  }
  if (Object.keys(fields).length > 0) throw new ValidationError(fields);
  return { name, url, intervalSeconds: intervalSeconds as number };
}

// Everything the status page shows for one monitor, computed from the last 24 hours.
function summarize(store: Store, monitor: Monitor, now: number) {
  const samples = store.checksSince(monitor.id, now - DAY);
  const last = store.recent(monitor.id, 1).at(0) ?? null;
  const times = samples.filter((sample) => sample.ok).map((sample) => sample.ms);
  return {
    ...monitor,
    state: last === null ? "pending" : last.ok ? "up" : "down",
    lastCheck: last,
    uptime24h: uptime(samples),
    avgMs: average(times),
    p95Ms: percentile(times, 95),
    bars: hourlyBuckets(samples, now),
  };
}

// Build the HTTP server. The caller decides when to listen and when to tick the scheduler.
export function createApp(store: Store, scheduler: Scheduler, options: AppOptions = {}): Server {
  const pageName = options.pageName ?? "Service status";
  const clock = options.now ?? Date.now;

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname } = url;
    const method = req.method ?? "GET";
    const expect = (...allowed: string[]): void => {
      if (!allowed.includes(method)) throw new HttpError(405, "method not allowed");
    };
    const now = clock();

    if (pathname === "/") {
      expect("GET");
      return send(res, 200, "text/html", await readFile(PAGE));
    }

    if (pathname === "/api/status") {
      expect("GET");
      const monitors = store.listMonitors().map((monitor) => summarize(store, monitor, now));
      return json(res, 200, { pageName, generatedAt: now, monitors });
    }

    if (pathname === "/api/monitors") {
      expect("POST");
      const input = parseMonitor(await readJson(req), options.allowPrivate ?? false);
      if (store.countMonitors() >= MAX_MONITORS) throw new HttpError(409, `the limit is ${MAX_MONITORS} monitors`);
      return json(res, 201, summarize(store, store.createMonitor(input, now), now));
    }

    const one = /^\/api\/monitors\/(\d{1,15})$/.exec(pathname);
    if (one) {
      expect("DELETE");
      store.deleteMonitor(Number(one[1]));
      res.writeHead(204).end();
      return;
    }

    const checkNow = /^\/api\/monitors\/(\d{1,15})\/check$/.exec(pathname);
    if (checkNow) {
      expect("POST");
      return json(res, 200, await scheduler.run(store.getMonitor(Number(checkNow[1]))));
    }

    const history = /^\/api\/monitors\/(\d{1,15})\/checks$/.exec(pathname);
    if (history) {
      expect("GET");
      const limit = Number(url.searchParams.get("limit") ?? 50);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new ValidationError({ limit: "must be a whole number from 1 to 500" });
      const monitor = store.getMonitor(Number(history[1]));
      return json(res, 200, store.recent(monitor.id, limit));
    }

    throw new HttpError(404, "not found");
  }

  return createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      if (error instanceof ValidationError) return json(res, 400, { error: error.message, fields: error.fields });
      if (error instanceof HttpError) return json(res, error.status, { error: error.message });
      if (error instanceof NotFoundError) return json(res, 404, { error: error.message });
      console.error(error);
      json(res, 500, { error: "internal server error" });
    });
  });
}
