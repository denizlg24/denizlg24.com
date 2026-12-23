import { GatewayError } from "./errors";

export interface QueueSettings {
  concurrency: number;
  maxQueue: number;
  queueTimeoutMs: number;
}

export interface Ticket {
  /** Resolves on a slot; rejects on `queue_timeout`. */
  granted: Promise<void>;
  /** 1 is next; null once running or gone. */
  position(): number | null;
  /** Gives the slot back, or leaves the queue. Safe to call twice. */
  release(): void;
}

interface Waiter {
  priority: number;
  background: boolean;
  seq: number;
  grant(): void;
}

function before(a: Waiter, b: Waiter): number {
  return (
    Number(a.background) - Number(b.background) ||
    b.priority - a.priority ||
    a.seq - b.seq
  );
}

export class ModelQueue {
  running = 0;
  private waiting: Waiter[] = [];

  constructor(private settings: QueueSettings) {}

  get queued(): number {
    return this.waiting.length;
  }

  configure(settings: QueueSettings): void {
    this.settings = settings;
    this.pump();
  }

  /**
   * `background` requests sort behind everything and are never refused or timed
   * out: nobody is waiting on them, and a failed one would be recorded as the
   * model's fault. They do not take up room in `maxQueue` either.
   */
  enqueue(options: {
    priority: number;
    seq: number;
    background: boolean;
  }): Ticket {
    const free =
      this.running < this.settings.concurrency && this.waiting.length === 0;
    const ahead = this.waiting.filter((waiter) => !waiter.background).length;
    if (!free && !options.background && ahead >= this.settings.maxQueue) {
      throw new GatewayError(429, "queue_full", "The model's queue is full", {
        retryAfter: 5,
      });
    }

    let state: "waiting" | "running" | "gone" = "waiting";
    let timer: Timer | undefined;
    let resolve: () => void = () => {};
    let reject: (error: Error) => void = () => {};
    const granted = new Promise<void>((onGrant, onReject) => {
      resolve = onGrant;
      reject = onReject;
    });
    granted.catch(() => {});

    const waiter: Waiter = {
      ...options,
      grant: () => {
        state = "running";
        clearTimeout(timer);
        this.running++;
        resolve();
      },
    };
    const leave = () => {
      clearTimeout(timer);
      this.waiting = this.waiting.filter((other) => other !== waiter);
      state = "gone";
    };

    this.waiting.push(waiter);
    this.waiting.sort(before);
    this.pump();

    if (!options.background && this.queued > 0 && state === "waiting") {
      timer = setTimeout(() => {
        leave();
        reject(
          new GatewayError(
            503,
            "queue_timeout",
            "Timed out waiting in the model's queue",
          ),
        );
      }, this.settings.queueTimeoutMs);
    }

    return {
      granted,
      position: () =>
        state === "waiting" ? this.waiting.indexOf(waiter) + 1 : null,
      release: () => {
        if (state === "waiting") leave();
        else if (state === "running") {
          state = "gone";
          this.running--;
          this.pump();
        }
      },
    };
  }

  private pump(): void {
    while (this.running < this.settings.concurrency) {
      const next = this.waiting.shift();
      if (!next) return;
      next.grant();
    }
  }
}

export class Queues {
  private readonly byModel = new Map<string, ModelQueue>();

  for(modelId: string, settings: QueueSettings): ModelQueue {
    const existing = this.byModel.get(modelId);
    if (existing) {
      existing.configure(settings);
      return existing;
    }
    const queue = new ModelQueue(settings);
    this.byModel.set(modelId, queue);
    return queue;
  }

  configure(rows: (QueueSettings & { id: string })[]): void {
    for (const row of rows) this.byModel.get(row.id)?.configure(row);
  }

  load(modelId: string): { running: number; queued: number } {
    const queue = this.byModel.get(modelId);
    return { running: queue?.running ?? 0, queued: queue?.queued ?? 0 };
  }
}
