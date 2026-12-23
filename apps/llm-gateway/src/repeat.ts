import { logError } from "./log";

/** Runs now and then `intervalMs` after each run ends, never overlapping. */
export class Repeating {
  private timer: Timer | undefined;
  private running: Promise<void> = Promise.resolve();
  stopped = false;

  constructor(
    private readonly name: string,
    private readonly intervalMs: number,
    private readonly work: () => Promise<unknown>,
  ) {}

  start(delayMs = 0): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.work()
        .then(() => {})
        .catch((error) => logError(this.name, error))
        .finally(() => this.start(this.intervalMs));
    }, delayMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
