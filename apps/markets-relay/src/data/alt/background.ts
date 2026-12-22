import { errorMessage } from "../../archive/util";

const running = new Map<string, Promise<unknown>>();
const failedAt = new Map<string, number>();
const RETRY_AFTER_MS = 5 * 60_000;

/** One run per name at a time; concurrent callers get the run in progress. */
export function singleFlight<T>(
  name: string,
  run: () => Promise<T>,
): Promise<T> {
  const current = running.get(name);
  if (current) return current as Promise<T>;
  const task = run()
    .then((value) => {
      failedAt.delete(name);
      return value;
    })
    .catch((error) => {
      failedAt.set(name, Date.now());
      throw error;
    })
    .finally(() => running.delete(name));
  running.set(name, task);
  return task;
}

/**
 * Starts a long build without making the request wait for it. A build that
 * just failed is left alone for a while so readers cannot hammer the source.
 */
export function startInBackground(name: string, run: () => Promise<unknown>) {
  if (running.has(name)) return;
  if (Date.now() - (failedAt.get(name) ?? 0) < RETRY_AFTER_MS) return;
  void singleFlight(name, run).catch((error) =>
    console.warn("[markets-relay] background build failed", {
      name,
      error: errorMessage(error).slice(0, 200),
    }),
  );
}
