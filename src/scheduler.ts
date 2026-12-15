import type { Result } from "./checker";
import { DAY } from "./stats";
import type { Check, Monitor, Store } from "./store";

export interface SchedulerOptions {
  // How a URL gets checked. Injected so tests can script the outcomes.
  probe: (url: string) => Promise<Result>;
  // The clock, in milliseconds since the epoch. Injected so tests can move time.
  now: () => number;
  // How long history is kept. Thirty days by default.
  retentionMs?: number;
}

// Decides which monitors are due and runs their checks. It holds no timer of its
// own: something outside calls tick() on a schedule, which keeps it easy to test.
export class Scheduler {
  private readonly inFlight = new Map<number, Promise<Check>>();

  constructor(
    private readonly store: Store,
    private readonly options: SchedulerOptions,
  ) {}

  // Check one monitor now. If a check for it is already running, join that one
  // instead of starting a second.
  run(monitor: Monitor): Promise<Check> {
    const running = this.inFlight.get(monitor.id);
    if (running) return running;
    const check = this.options
      .probe(monitor.url)
      .then((result) => this.store.record(monitor.id, this.options.now(), result))
      .finally(() => this.inFlight.delete(monitor.id));
    this.inFlight.set(monitor.id, check);
    return check;
  }

  // Run every due check at once, wait for them all, then drop expired history.
  // Returns how many checks were started. One failing monitor never stops the others.
  async tick(): Promise<number> {
    const now = this.options.now();
    const due = this.store.due(now).filter((monitor) => !this.inFlight.has(monitor.id));
    await Promise.allSettled(due.map((monitor) => this.run(monitor)));
    this.store.prune(now - (this.options.retentionMs ?? 30 * DAY));
    return due.length;
  }
}
