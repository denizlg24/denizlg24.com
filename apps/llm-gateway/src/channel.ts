const encoder = new TextEncoder();
const SPACE = encoder.encode(" ");
// Far more than a reader keeping up ever lets pile up, so an engine's answer is
// normally taken whole, and its slot freed, however slowly the caller reads.
const HIGH_WATER_BYTES = 8 * 1024 * 1024;

export interface Channel {
  /** Starts the keepalive clock. */
  arm(): void;
  /** Stops it, so that an answer in hand keeps its own status. */
  disarm(): void;
  header(name: string, value: string): void;
  /** Sends the 200 of a stream. */
  open(): void;
  readonly opened: boolean;
  /** Queues the chunk, waiting only when the consumer is far behind. */
  write(chunk: Uint8Array): Promise<void>;
  /** Waits for the consumer to take what is queued; false if it stalled. */
  flushed(): Promise<boolean>;
  /** A whole answer with its own status; only before anything has been sent. */
  complete(status: number, body: string, headers?: HeadersInit): void;
  end(): void;
}

/** For evaluations, whose answer is read from the trace, not from a response. */
export class NullChannel implements Channel {
  readonly opened = false;
  arm(): void {}
  disarm(): void {}
  header(): void {}
  open(): void {}
  async write(): Promise<void> {}
  async flushed(): Promise<boolean> {
    return true;
  }
  complete(): void {}
  end(): void {}
}

/**
 * The response of one request. It does not exist until something has to be sent:
 * an answer quicker than the keepalive interval keeps its true status, a slower
 * one is committed to 200 and padded until it arrives.
 */
export class HttpChannel implements Channel {
  readonly response: Promise<Response>;
  opened = false;
  private closed = false;
  private ending = false;
  private stalled = false;
  private readonly headers = new Headers();
  private resolve: (response: Response) => void = () => {};
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  private queue: Uint8Array[] = [];
  private queuedBytes = 0;
  private demand = false;
  private keepaliveTimer: Timer | undefined;
  private stallTimer: Timer | undefined;
  private blockedMs = 0;
  private progressed: (() => void) | null = null;

  constructor(
    private readonly options: {
      stream: boolean;
      keepaliveMs: number;
      stallMs: number;
      keepalive: () => string;
      signal: AbortSignal;
      onCancel: () => void;
      onStall: () => void;
    },
  ) {
    this.response = new Promise((resolve) => {
      this.resolve = resolve;
    });
    options.signal.addEventListener("abort", () => this.notify(), {
      once: true,
    });
  }

  header(name: string, value: string): void {
    this.headers.set(name, value);
  }

  arm(): void {
    if (this.closed || this.ending) return;
    clearTimeout(this.keepaliveTimer);
    this.keepaliveTimer = setTimeout(
      () => this.beat(),
      this.options.keepaliveMs,
    );
  }

  disarm(): void {
    clearTimeout(this.keepaliveTimer);
  }

  private beat(): void {
    if (this.closed || this.ending) return;
    this.open();
    // Data already waiting is proof of life enough.
    if (this.queue.length === 0) {
      this.send(
        this.options.stream ? encoder.encode(this.options.keepalive()) : SPACE,
      );
    }
    this.arm();
  }

  open(): void {
    if (this.opened || this.closed) return;
    this.opened = true;
    const body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        pull: () => {
          this.demand = true;
          this.feed();
        },
        cancel: () => {
          this.shut();
          this.options.onCancel();
        },
      },
      // Nothing is taken until the socket asks, which is what shows a stall.
      { highWaterMark: 0 },
    );
    this.headers.set(
      "content-type",
      this.options.stream ? "text/event-stream" : "application/json",
    );
    this.headers.set("cache-control", "no-cache, no-transform");
    this.headers.set("x-accel-buffering", "no");
    this.resolve(new Response(body, { status: 200, headers: this.headers }));
  }

  private notify(): void {
    this.progressed?.();
    this.progressed = null;
  }

  private shut(): void {
    this.closed = true;
    this.queue = [];
    this.queuedBytes = 0;
    clearTimeout(this.keepaliveTimer);
    clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
    this.notify();
  }

  private giveUp(): void {
    if (this.closed) return;
    this.stalled = true;
    this.shut();
    this.controller?.error(new Error("the caller stopped reading"));
    this.options.onStall();
  }

  private send(chunk: Uint8Array): void {
    this.queue.push(chunk);
    this.queuedBytes += chunk.length;
    this.feed();
  }

  private feed(): void {
    if (this.closed || !this.controller) return;
    const chunk = this.demand ? this.queue.shift() : undefined;
    if (chunk) {
      this.demand = false;
      this.queuedBytes -= chunk.length;
      this.controller.enqueue(chunk);
      clearTimeout(this.stallTimer);
      this.stallTimer = undefined;
      this.notify();
    }
    if (this.queue.length > 0) {
      this.stallTimer ??= setTimeout(() => this.giveUp(), this.options.stallMs);
    } else if (this.ending) {
      this.controller.close();
      this.shut();
    }
  }

  /** Waits for `done`, giving up on the caller after `ms`. */
  private async waitFor(done: () => boolean, ms: number): Promise<void> {
    let timer: Timer | undefined;
    const expired = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), Math.max(0, ms));
    });
    while (!done() && !this.closed && !this.options.signal.aborted) {
      const progress = new Promise<false>((resolve) => {
        this.progressed = () => resolve(false);
      });
      if (await Promise.race([progress, expired])) {
        this.giveUp();
        break;
      }
    }
    clearTimeout(timer);
  }

  async write(chunk: Uint8Array): Promise<void> {
    this.open();
    if (this.closed) return;
    this.send(chunk);
    this.arm();
    if (this.queuedBytes <= HIGH_WATER_BYTES) return;
    // Cumulative, or a trickle would hold the engine back for ever.
    const since = performance.now();
    await this.waitFor(
      () => this.queuedBytes <= HIGH_WATER_BYTES,
      this.options.stallMs - this.blockedMs,
    );
    this.blockedMs += performance.now() - since;
  }

  async flushed(): Promise<boolean> {
    this.disarm();
    await this.waitFor(() => this.queue.length === 0, this.options.stallMs);
    return !this.stalled;
  }

  complete(status: number, body: string, headers?: HeadersInit): void {
    if (this.closed || this.opened) return;
    for (const [name, value] of new Headers(headers)) {
      this.headers.set(name, value);
    }
    this.headers.set("content-type", "application/json");
    this.shut();
    this.resolve(new Response(body, { status, headers: this.headers }));
  }

  end(): void {
    if (this.closed || this.ending) return;
    this.open();
    this.ending = true;
    this.disarm();
    this.feed();
  }
}
