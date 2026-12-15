import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { probe } from "../src/checker";
import { checkTarget, isPrivateHost } from "../src/guard";
import { average, HOUR, hourlyBuckets, percentile, uptime } from "../src/stats";

const sample = (at: number, ok = true, ms = 100) => ({ at, ok, ms });

test("uptime is the share of passing checks, or null without data", () => {
  assert.equal(uptime([]), null);
  assert.equal(uptime([sample(1), sample(2)]), 100);
  assert.equal(uptime([sample(1), sample(2), sample(3, false)]), 66.67);
  assert.equal(uptime([sample(1, false)]), 0);
});

test("average and percentile", () => {
  assert.equal(average([]), null);
  assert.equal(average([100, 101]), 101);
  assert.equal(percentile([], 95), null);
  const values = Array.from({ length: 100 }, (_, index) => index + 1);
  assert.equal(percentile(values, 95), 95);
  assert.equal(percentile(values, 50), 50);
  assert.equal(percentile(values, 100), 100);
  assert.equal(percentile([30, 10, 20], 95), 30);
  assert.equal(percentile([42], 50), 42);
  assert.throws(() => percentile([1], 0), RangeError);
});

test("hourlyBuckets places checks in the right hour, oldest first", () => {
  const now = 100 * HOUR;
  const buckets = hourlyBuckets(
    [sample(now), sample(now - 1, false), sample(now - HOUR), sample(now - 23 * HOUR - 1), sample(now - 24 * HOUR), sample(now + 1)],
    now,
  );
  assert.equal(buckets.length, 24);
  assert.deepEqual(buckets[23], { total: 2, failed: 1 });
  assert.deepEqual(buckets[22], { total: 1, failed: 0 });
  assert.deepEqual(buckets[0], { total: 1, failed: 0 });
  assert.equal(buckets.reduce((sum, bucket) => sum + bucket.total, 0), 4);
});

test("the guard refuses local and private targets", () => {
  for (const host of ["localhost", "app.localhost", "printer.local", "intranet", "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "[::1]", "[fd00::1]", "[fe80::1]"]) {
    assert.equal(isPrivateHost(host), true, host);
    assert.throws(() => checkTarget(`http://${host}/`), RangeError, host);
  }
  for (const host of ["example.com", "8.8.8.8", "172.32.0.1", "192.169.1.1", "[2606:4700::1111]"]) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test("the guard accepts only plain http and https URLs", () => {
  assert.equal(checkTarget("https://example.com"), "https://example.com/");
  assert.equal(checkTarget("http://127.0.0.1:8080/health", true), "http://127.0.0.1:8080/health");
  assert.throws(() => checkTarget("ftp://example.com"), /http or https/);
  assert.throws(() => checkTarget("file:///etc/passwd"), /http or https/);
  assert.throws(() => checkTarget("https://user:secret@example.com"), /username or password/);
  assert.throws(() => checkTarget("not a url"), /full URL/);
});

// A tiny target server for the probe to hit.
const target = createServer((req, res) => {
  if (req.url === "/ok") return void res.writeHead(200).end("fine");
  if (req.url === "/moved") return void res.writeHead(302, { location: "/ok" }).end();
  if (req.url === "/broken") return void res.writeHead(503).end();
  // "/slow" never answers.
});
let base = "";

before(async () => {
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(target.address() as AddressInfo).port}`;
});

after(() => {
  target.closeAllConnections();
  target.close();
});

test("probe reports a healthy response", async () => {
  const result = await probe(`${base}/ok`);
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.error, "");
  assert.ok(result.ms >= 0 && result.ms < 5000);
});

test("probe treats a redirect as up without following it", async () => {
  const result = await probe(`${base}/moved`);
  assert.deepEqual([result.ok, result.status], [true, 302]);
});

test("probe reports server errors, timeouts and refused connections without throwing", async () => {
  const broken = await probe(`${base}/broken`);
  assert.deepEqual([broken.ok, broken.status, broken.error], [false, 503, "HTTP 503"]);

  const slow = await probe(`${base}/slow`, { timeoutMs: 150 });
  assert.deepEqual([slow.ok, slow.status, slow.error], [false, null, "timed out after 150 ms"]);
  assert.ok(slow.ms >= 100);

  const refused = await probe("http://127.0.0.1:1/");
  assert.equal(refused.ok, false);
  assert.equal(refused.status, null);
  assert.notEqual(refused.error, "");
});
