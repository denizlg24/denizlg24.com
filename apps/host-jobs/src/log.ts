import { open, stat } from "node:fs/promises";
import type { HostJobLogPage } from "@repo/schemas/cloud";
import { isMissing } from "./files";

const LOG_CHUNK = 4 * 1024 * 1024;
const LOG_PAGE = 512 * 1024;
const LOG_POLL_MS = 250;

/** Up to 4 MB from `offset`. */
export async function readFrom(
  path: string,
  offset: number,
): Promise<Uint8Array> {
  const handle = await open(path, "r").catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (!handle) return new Uint8Array();
  try {
    const { size } = await handle.stat();
    const length = Math.min(LOG_CHUNK, Math.max(0, size - offset));
    const buffer = new Uint8Array(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Drops a character cut off at the end of `bytes`. */
export function completeUtf8(bytes: Uint8Array): Uint8Array {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back] ?? 0;
    if ((byte & 0xc0) === 0x80) continue;
    const width = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return width > back ? bytes.subarray(0, bytes.length - back) : bytes;
  }
  return bytes;
}

export async function readLogPage(options: {
  path: string;
  /** Undefined starts with the tail. */
  after: number | undefined;
  waitMs: number;
  ended: () => boolean;
  signal: AbortSignal;
}): Promise<HostJobLogPage> {
  const { path, ended, signal } = options;
  const deadline = Date.now() + options.waitMs;
  const sizeNow = () =>
    stat(path).then(
      (found) => found.size,
      (error: unknown) => {
        if (isMissing(error)) return 0;
        throw error;
      },
    );
  let start = options.after;
  let truncated = false;
  if (start === undefined) {
    start = Math.max(0, (await sizeNow()) - LOG_PAGE);
    truncated = start > 0;
  }
  while (true) {
    // Asked before the read: bytes written up to the end must not be missed.
    const done = ended();
    let bytes = (await readFrom(path, start)).subarray(0, LOG_PAGE);
    let from = start;
    if (truncated) {
      const newline = bytes.indexOf(10);
      if (newline >= 0) {
        bytes = bytes.subarray(newline + 1);
        from += newline + 1;
      }
    }
    if (!done || bytes.byteLength === LOG_PAGE) bytes = completeUtf8(bytes);
    if (
      bytes.byteLength > 0 ||
      done ||
      signal.aborted ||
      Date.now() >= deadline
    ) {
      const cursor = from + bytes.byteLength;
      return {
        cursor,
        data: new TextDecoder().decode(bytes),
        truncated,
        done: done && cursor >= (await sizeNow()),
      };
    }
    await Bun.sleep(LOG_POLL_MS);
  }
}
