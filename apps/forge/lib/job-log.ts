import { isApiError } from "@repo/cloud-ui/api-error";
import type { HostJobLogPage } from "@repo/schemas/cloud";

const RETRY_MS = 2_000;
/** After a read that brought nothing, should the server not hold one open. */
const QUIET_MS = 500;
/** A page at least this long means more is waiting behind it. */
const FULL_PAGE = 32_000;
/** `hostJobTerminalInputSchema` caps one request. */
const INPUT_MAX_CHARS = 4_000;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish);
  });

/**
 * Reads a log to its end, one request at a time: the next starts only after
 * `onPage` is through with the last. Stops when the job is done, when it no
 * longer exists, or on abort; anything else is retried from the same place.
 */
export async function followLog({
  read,
  onPage,
  onError,
  signal,
  paceMs,
  sleep = wait,
}: {
  read: (after: number | null, signal: AbortSignal) => Promise<HostJobLogPage>;
  onPage: (page: HostJobLogPage) => void | Promise<void>;
  onError: (error: Error) => void;
  signal: AbortSignal;
  /** Between two reads of a job that keeps writing. */
  paceMs: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}): Promise<void> {
  let after: number | null = null;
  while (!signal.aborted) {
    try {
      const page = await read(after, signal);
      if (signal.aborted) return;
      after = page.cursor;
      await onPage(page);
      if (page.done) return;
      if (page.data.length < FULL_PAGE) {
        await sleep(page.data ? paceMs : QUIET_MS, signal);
      }
    } catch (cause) {
      if (signal.aborted) return;
      onError(cause instanceof Error ? cause : new Error("Request failed"));
      if (isApiError(cause) && cause.status === 404) return;
      await sleep(RETRY_MS, signal);
    }
  }
}

/** Input in pieces the API takes, never cutting a character in two. */
export function splitInput(data: string, limit = INPUT_MAX_CHARS): string[] {
  const parts: string[] = [];
  let start = 0;
  while (start < data.length) {
    let end = Math.min(data.length, start + limit);
    const last = data.charCodeAt(end - 1);
    if (
      end < data.length &&
      end - start > 1 &&
      last >= 0xd800 &&
      last <= 0xdbff
    )
      end -= 1;
    parts.push(data.slice(start, end));
    start = end;
  }
  return parts;
}

/**
 * Takes input as it is typed and posts it in order, one request at a time.
 * What is typed while one is out goes together in the next. After a failure
 * the rest is dropped: half a command must not reach the job.
 */
export function inputSender(
  post: (data: string) => Promise<void>,
  onError: (error: Error) => void,
  batchMs = 15,
): (data: string) => void {
  let buffer = "";
  let busy = false;
  const drain = async () => {
    try {
      while (buffer) {
        const [next = ""] = splitInput(buffer);
        buffer = buffer.slice(next.length);
        await post(next);
      }
    } catch (cause) {
      buffer = "";
      onError(cause instanceof Error ? cause : new Error("Not sent"));
    } finally {
      busy = false;
    }
  };
  return (data) => {
    buffer += data;
    if (busy || !buffer) return;
    busy = true;
    setTimeout(() => void drain(), batchMs);
  };
}
