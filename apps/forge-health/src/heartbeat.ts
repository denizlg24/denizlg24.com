import type { FetchLike } from "./probes";

export const HEARTBEAT_TIMEOUT_MS = 5_000;

/**
 * Fire-and-forget: the sentinel's own liveness signal must never be able to
 * slow or fail a sample, so the request is not awaited and its errors only
 * reach `onError`. An empty or missing URL makes it a no-op.
 */
export function createHeartbeat(
  url: string | undefined,
  fetchImplementation: FetchLike = fetch,
  onError: (error: unknown) => void = () => undefined,
): () => void {
  if (!url) return () => undefined;
  return () => {
    void (async () => {
      const response = await fetchImplementation(url, {
        signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
      });
      await response.body?.cancel();
    })().catch(onError);
  };
}
