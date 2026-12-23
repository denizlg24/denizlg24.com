import { GatewayError } from "./errors";
import type { Safety } from "./safety";

/** Bounds how long the engine may stay silent, and aborts it when it does. */
export class EngineWatch {
  private readonly hung = new AbortController();
  private readonly dispatched = performance.now();
  /** Aborted by the request ending or by the engine hanging. */
  readonly signal: AbortSignal;

  constructor(
    private readonly request: AbortSignal,
    private readonly safety: Safety,
  ) {
    this.signal = AbortSignal.any([request, this.hung.signal]);
  }

  /**
   * Until output has started the allowance is one deadline from dispatch;
   * after it, a gap between reads.
   */
  wait<T>(work: Promise<T>, started: boolean): Promise<T> {
    const allowed = started
      ? this.safety.silenceMs
      : this.dispatched + this.safety.firstByteMs - performance.now();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          reject(
            new GatewayError(
              504,
              "upstream_timeout",
              "The model engine stopped responding",
            ),
          );
          this.hung.abort();
        },
        Math.max(0, allowed),
      );
      const abort = () => reject(this.request.reason);
      if (this.request.aborted) abort();
      else this.request.addEventListener("abort", abort, { once: true });
      work.then(resolve, reject).finally(() => {
        clearTimeout(timer);
        this.request.removeEventListener("abort", abort);
      });
    });
  }
}
