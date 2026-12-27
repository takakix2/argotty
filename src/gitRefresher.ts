// gitRefresher.ts — throttles one pane's git queries (`gitStatus.ts`).
// Reads neither DOM nor Tauri, so tests (`tests/frontend/gitRefresher.test.ts`) can drive it with a fake clock.

/** Ask again while drawing the footer if this much time has passed since the last ask. */
export const STALE_MS = 5_000;
/** Minimum gap between consecutive asks in one pane (rapid returns to the prompt do not hammer git). */
export const MIN_GAP_MS = 500;
/**
 * Throttles one pane's asks. Requests during a run are merged into one, and consecutive runs are `minGap` apart.
 * Knows nothing of DOM or Tauri (tests drive it with a fake clock).
 */
export class GitRefresher {
  private running = false;
  private again = false;
  private lastStart = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly run: () => Promise<void>,
    private readonly now: () => number = () => Date.now(),
    private readonly later: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = (fn, ms) => setTimeout(fn, ms),
    private readonly minGap = MIN_GAP_MS,
  ) {}

  /** Time since the last start (Infinity if never started). */
  sinceLastStart(): number {
    return this.now() - this.lastStart;
  }

  request(): void {
    if (this.running || this.timer !== undefined) {
      this.again = this.running || this.again;
      return;
    }
    const wait = this.minGap - this.sinceLastStart();
    if (wait > 0) {
      this.timer = this.later(() => {
        this.timer = undefined;
        this.start();
      }, wait);
      return;
    }
    this.start();
  }

  private start(): void {
    this.running = true;
    this.again = false;
    this.lastStart = this.now();
    void this.run().finally(() => {
      this.running = false;
      if (this.again) this.request();
    });
  }

  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.again = false;
  }
}
