// The numbers on the status page, as pure functions over a list of checks.

export interface Sample {
  // When the check ran, in milliseconds since the epoch.
  at: number;
  ok: boolean;
  ms: number;
}

export interface Bucket {
  total: number;
  failed: number;
}

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

// Share of checks that passed, as a percentage with two decimals. Null when there is no data,
// because "no checks yet" is not the same as 0% or 100%.
export function uptime(samples: readonly Sample[]): number | null {
  if (samples.length === 0) return null;
  const passed = samples.filter((sample) => sample.ok).length;
  return Math.round((passed / samples.length) * 10000) / 100;
}

export function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

// Nearest-rank percentile: the smallest value that at least p percent of the values do not exceed.
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  if (p <= 0 || p > 100) throw new RangeError("percentile must be above 0 and at most 100");
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1];
}

// Split the window that ends at `now` into equal hourly buckets, oldest first.
// Samples outside the window are ignored.
export function hourlyBuckets(samples: readonly Sample[], now: number, hours = 24): Bucket[] {
  const buckets: Bucket[] = Array.from({ length: hours }, () => ({ total: 0, failed: 0 }));
  const start = now - hours * HOUR;
  for (const sample of samples) {
    if (sample.at <= start || sample.at > now) continue;
    const index = Math.min(hours - 1, Math.floor((sample.at - start - 1) / HOUR));
    buckets[index].total += 1;
    if (!sample.ok) buckets[index].failed += 1;
  }
  return buckets;
}
