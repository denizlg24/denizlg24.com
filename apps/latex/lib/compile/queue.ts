import "server-only";

/** A handful of builds at once; everybody else waits their turn. */
export class Queue {
  private active = 0;
  private readonly waiting: {
    start: () => void;
    moved: (n: number) => void;
  }[] = [];

  constructor(private readonly width: number) {}

  async enter(
    onMove: (ahead: number) => void,
    signal: AbortSignal,
  ): Promise<() => void> {
    signal.throwIfAborted();
    if (this.active >= this.width) {
      await new Promise<void>((resolve, reject) => {
        const entry = { start: () => resolve(), moved: onMove };
        const abandon = () => {
          const index = this.waiting.indexOf(entry);
          if (index < 0) return;
          this.waiting.splice(index, 1);
          this.recount();
          reject(signal.reason);
        };
        entry.start = () => {
          signal.removeEventListener("abort", abandon);
          resolve();
        };
        signal.addEventListener("abort", abandon, { once: true });
        this.waiting.push(entry);
        onMove(this.waiting.length);
      });
    } else {
      this.active += 1;
    }
    let left = false;
    return () => {
      if (left) return;
      left = true;
      const next = this.waiting.shift();
      // The place passes straight on, so nobody can slip in between.
      if (next) next.start();
      else this.active -= 1;
      this.recount();
    };
  }

  private recount(): void {
    this.waiting.forEach((entry, index) => {
      entry.moved(index + 1);
    });
  }
}
