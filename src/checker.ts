export interface Result {
  ok: boolean;
  // The HTTP status, or null when no response arrived at all.
  status: number | null;
  ms: number;
  // Empty when the check passed.
  error: string;
}

export interface ProbeOptions {
  timeoutMs?: number;
  fetch?: typeof fetch;
}

function describe(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return "request failed";
  if (error.name === "TimeoutError" || error.name === "AbortError") return `timed out after ${timeoutMs} ms`;
  // fetch wraps network failures; the useful part (ECONNREFUSED, ENOTFOUND) is on the cause.
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : error.message;
}

// One check. It never throws: every outcome, including a timeout or a refused
// connection, comes back as a Result so it can be stored and shown.
export async function probe(url: string, options: ProbeOptions = {}): Promise<Result> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const request = options.fetch ?? fetch;
  const started = performance.now();
  const elapsed = (): number => Math.round(performance.now() - started);
  try {
    // Redirects are not followed: a 3xx counts as "up", and the monitor cannot be
    // bounced to an address the guard would have refused.
    const response = await request(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "pulse-uptime-monitor" },
    });
    const ms = elapsed();
    await response.body?.cancel();
    const ok = response.status >= 200 && response.status < 400;
    return { ok, status: response.status, ms, error: ok ? "" : `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, status: null, ms: elapsed(), error: describe(error, timeoutMs) };
  }
}
