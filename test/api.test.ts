import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Result } from "../src/checker";
import { Scheduler } from "../src/scheduler";
import { createApp } from "../src/server";
import { DAY } from "../src/stats";
import { Store, type Check, type Monitor } from "../src/store";

// Both time and the network are scripted, so nothing here waits or goes online.
let now = Date.UTC(2026, 2, 13, 10, 0, 0);
const up = (ms: number): Result => ({ ok: true, status: 200, ms, error: "" });
const down: Result = { ok: false, status: 503, ms: 20, error: "HTTP 503" };
const script: Result[] = [];
const probed: string[] = [];
let hold: Promise<void> | null = null;

async function fakeProbe(url: string): Promise<Result> {
  probed.push(url);
  if (hold) await hold;
  return script.shift() ?? up(50);
}

const store = new Store(":memory:");
const scheduler = new Scheduler(store, { probe: fakeProbe, now: () => now });
const server = createApp(store, scheduler, { pageName: "Acme status", allowPrivate: true, now: () => now });
const strict = createApp(store, scheduler, { now: () => now });
let base = "";
let strictBase = "";

type Summary = Monitor & {
  state: string;
  lastCheck: Check | null;
  uptime24h: number | null;
  avgMs: number | null;
  p95Ms: number | null;
  bars: { total: number; failed: number }[];
};
type Status = { pageName: string; generatedAt: number; monitors: Summary[] };
type Problem = { error: string; fields?: Record<string, string> };

async function call<T>(path: string, method = "GET", body?: unknown, root = base): Promise<{ status: number; data: T }> {
  const response = await fetch(root + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (response.status === 204 ? null : await response.json()) as T };
}

const status = async (): Promise<Summary[]> => (await call<Status>("/api/status")).data.monitors;
const add = (name: string, url: string, intervalSeconds = 60) =>
  call<Summary>("/api/monitors", "POST", { name, url, intervalSeconds });

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  await new Promise<void>((resolve) => strict.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  strictBase = `http://localhost:${(strict.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  strict.close();
  store.close();
});

test("serves the status page", async () => {
  const page = await fetch(base);
  assert.match(await page.text(), /<title>pulse<\/title>/);
  const empty = (await call<Status>("/api/status")).data;
  assert.deepEqual([empty.pageName, empty.generatedAt, empty.monitors], ["Acme status", now, []]);
});

test("rejects bad monitors, and private targets unless they are allowed", async () => {
  const bad = await call<Problem>("/api/monitors", "POST", { name: " ", url: "ftp://example.com", intervalSeconds: 5 });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.data.fields ?? {}).sort(), ["intervalSeconds", "name", "url"]);
  const blocked = await call<Problem>("/api/monitors", "POST", { name: "Metadata", url: "http://169.254.169.254/" }, strictBase);
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.fields?.url, "must not point at a private or local address");
  assert.deepEqual(await status(), []);
});

test("a new monitor is pending, with an empty 24 hour history", async () => {
  const created = await add("Website", "https://example.com");
  assert.equal(created.status, 201);
  const [site] = await status();
  assert.deepEqual([site.name, site.url, site.intervalSeconds, site.state], ["Website", "https://example.com/", 60, "pending"]);
  assert.deepEqual([site.lastCheck, site.uptime24h, site.avgMs, site.p95Ms], [null, null, null, null]);
  assert.equal(site.bars.length, 24);
  assert.ok(site.bars.every((bucket) => bucket.total === 0));
});

test("tick runs only the monitors that are due", async () => {
  assert.equal(await scheduler.tick(), 1);
  assert.equal(await scheduler.tick(), 0);
  now += 59_000;
  assert.equal(await scheduler.tick(), 0);
  now += 1_000;
  await add("API", "https://api.example.com/health", 300);
  assert.equal(await scheduler.tick(), 2);
  now += 60_000;
  assert.equal(await scheduler.tick(), 1);
  assert.deepEqual(probed, [
    "https://example.com/",
    "https://example.com/",
    "https://api.example.com/health",
    "https://example.com/",
  ]);
});

test("the summary reflects what the checks found", async () => {
  script.push(up(150), down);
  for (let round = 0; round < 2; round++) {
    now += 60_000;
    await scheduler.tick();
  }
  const [site, api] = await status();
  assert.equal(site.state, "down");
  assert.equal(site.lastCheck?.error, "HTTP 503");
  assert.equal(site.uptime24h, 80);
  assert.equal(site.avgMs, 75);
  assert.equal(site.p95Ms, 150);
  assert.deepEqual(site.bars[23], { total: 5, failed: 1 });
  assert.deepEqual([api.state, api.uptime24h], ["up", 100]);
});

test("check now runs immediately and is recorded", async () => {
  const [site] = await status();
  script.push(up(33));
  const check = await call<Check>(`/api/monitors/${site.id}/check`, "POST", {});
  assert.deepEqual([check.status, check.data.ok, check.data.ms, check.data.at], [200, true, 33, now]);
  const history = (await call<Check[]>(`/api/monitors/${site.id}/checks?limit=2`)).data;
  assert.deepEqual(history.map((entry) => entry.ms), [33, 20]);
  assert.equal((await status())[0].state, "up");
  assert.equal((await call<Problem>(`/api/monitors/${site.id}/checks?limit=0`)).status, 400);
  assert.equal((await call<Problem>("/api/monitors/999/check", "POST", {})).status, 404);
});

test("a slow check is not started twice", async () => {
  let release = (): void => {};
  hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const before = probed.length;
  now += 10 * 60_000;
  const first = scheduler.tick();
  const second = scheduler.tick();
  release();
  hold = null;
  assert.deepEqual([await first, await second], [2, 0]);
  assert.equal(probed.length - before, 2);
});

test("old history is pruned", async () => {
  const [site] = await status();
  now += 31 * DAY;
  await scheduler.tick();
  const history = (await call<Check[]>(`/api/monitors/${site.id}/checks?limit=500`)).data;
  assert.equal(history.length, 1);
  assert.equal(history[0].at, now);
});

test("removing a monitor removes its history", async () => {
  const [site, api] = await status();
  assert.equal((await call<null>(`/api/monitors/${site.id}`, "DELETE")).status, 204);
  assert.deepEqual((await status()).map((monitor) => monitor.id), [api.id]);
  assert.equal((await call<Problem>(`/api/monitors/${site.id}/checks`)).status, 404);
  assert.equal((await call<Problem>(`/api/monitors/${site.id}`, "DELETE")).status, 404);
  assert.equal(store.recent(site.id, 10).length, 0);
});

test("unknown routes and wrong methods", async () => {
  assert.equal((await call<Problem>("/api/nope")).status, 404);
  assert.equal((await call<Problem>("/api/status", "POST", {})).status, 405);
  assert.equal((await call<Problem>("/api/monitors")).status, 405);
});
