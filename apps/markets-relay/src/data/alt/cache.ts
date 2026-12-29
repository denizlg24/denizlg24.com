import type { z } from "zod";
import { readDocument, writeDocument } from "../store";
import { AltUnavailable } from "./types";

type Entry = { value: unknown; fetchedAt: number };

const inflight = new Map<string, Promise<Cached<unknown>>>();
const coolingUntil = new Map<string, number>();
const cooldownMs = 2 * 60_000;

export type Cached<T> = { value: T; fetchedAt: number; stale: boolean };

const read = (source: string, key: string): Promise<Entry | null> =>
  readDocument(source, key);

/** The stored copy regardless of age, for documents a loader extends rather than replaces. */
export async function peekCached<S extends z.ZodType>(
  source: string,
  key: string,
  schema: S,
): Promise<z.infer<S> | null> {
  const hit = await read(source, key).catch(() => null);
  const parsed = hit ? schema.safeParse(hit.value) : null;
  return parsed?.success ? (parsed.data as z.infer<S>) : null;
}

/**
 * Read-through cache for one publisher document. A fresh row is served as is;
 * an expired one triggers a refresh, and if the refresh fails the old row is
 * served marked stale while the source cools down. Concurrent callers share
 * one refresh. `ttlMs: Infinity` caches immutable documents (a filing by
 * accession number) forever. A function gets when the held copy was read, for
 * documents that settle some time after the day they are about.
 */
export async function cached<S extends z.ZodType>(options: {
  source: string;
  key: string;
  ttlMs: number | ((fetchedAt: number) => number);
  schema: S;
  load: () => Promise<z.infer<S>>;
  /** False for payloads whose history is not worth a version per refresh (a large raw file). */
  versions?: boolean;
}): Promise<Cached<z.infer<S>>> {
  const { source, key, schema, load } = options;
  const ttlAt = (fetchedAt: number) =>
    typeof options.ttlMs === "function"
      ? options.ttlMs(fetchedAt)
      : options.ttlMs;
  const id = `${source}\u0000${key}`;
  const running = inflight.get(id);
  if (running) return running as Promise<Cached<z.infer<S>>>;
  const task = (async (): Promise<Cached<z.infer<S>>> => {
    const hit = await read(source, key).catch(() => null);
    const parsed = hit ? schema.safeParse(hit.value) : null;
    const previous =
      hit && parsed?.success
        ? { value: parsed.data as z.infer<S>, fetchedAt: hit.fetchedAt }
        : null;
    if (previous && Date.now() - previous.fetchedAt < ttlAt(previous.fetchedAt))
      return { ...previous, stale: false };
    if (Date.now() < (coolingUntil.get(source) ?? 0)) {
      if (previous) return { ...previous, stale: true };
      throw new AltUnavailable(`${source} is unavailable right now.`);
    }
    try {
      const value = schema.parse(await load()) as z.infer<S>;
      await writeDocument(source, key, value, {
        versions: options.versions ?? ttlAt(Date.now()) > 0,
      }).catch((error) =>
        console.warn("[markets-relay] data store write failed", {
          source,
          error:
            error instanceof Error ? error.message.slice(0, 200) : "unknown",
        }),
      );
      return { value, fetchedAt: Date.now(), stale: false };
    } catch (error) {
      if (!(error instanceof AltUnavailable) || error.transient)
        coolingUntil.set(source, Date.now() + cooldownMs);
      // A caller that rations downloads signals "skipped, not failed" with a permanent 503.
      const rationed =
        error instanceof AltUnavailable &&
        error.status === 503 &&
        !error.transient;
      if (!rationed)
        console.warn("[markets-relay] data refresh failed", {
          source,
          key: key.slice(0, 80),
          error:
            error instanceof Error ? error.message.slice(0, 200) : "unknown",
        });
      if (previous) return { ...previous, stale: true };
      throw error instanceof AltUnavailable
        ? error
        : new AltUnavailable(`${source} is unavailable right now.`);
    }
  })().finally(() => inflight.delete(id));
  inflight.set(id, task as Promise<Cached<unknown>>);
  return task;
}
