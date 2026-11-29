import type { z } from "zod";
import { readDocument, writeDocument } from "../store";
import type { Cached } from "./cache";
import { AltUnavailable } from "./types";

const inflight = new Map<string, Promise<Cached<unknown>>>();

/**
 * `cached()` without the per-source cooldown, for publishers that answer
 * per request (a symbol, a document) where one failure says nothing about the
 * next. A failed refresh still serves the stored copy marked stale.
 */
export async function readThrough<S extends z.ZodType>(options: {
  source: string;
  key: string;
  ttlMs: number;
  schema: S;
  load: () => Promise<z.infer<S>>;
  versions?: boolean;
}): Promise<Cached<z.infer<S>>> {
  const { source, key, ttlMs, schema, load } = options;
  const id = `${source}\u0000${key}`;
  const running = inflight.get(id);
  if (running) return running as Promise<Cached<z.infer<S>>>;
  const task = (async (): Promise<Cached<z.infer<S>>> => {
    const hit = await readDocument(source, key).catch(() => null);
    const parsed = hit ? schema.safeParse(hit.value) : null;
    const previous =
      hit && parsed?.success
        ? { value: parsed.data as z.infer<S>, fetchedAt: hit.fetchedAt }
        : null;
    if (previous && Date.now() - previous.fetchedAt < ttlMs)
      return { ...previous, stale: false };
    try {
      const value = schema.parse(await load()) as z.infer<S>;
      await writeDocument(source, key, value, {
        versions: options.versions ?? ttlMs > 0,
      }).catch((error) =>
        console.warn("[markets-relay] data store write failed", {
          source,
          error:
            error instanceof Error ? error.message.slice(0, 200) : "unknown",
        }),
      );
      return { value, fetchedAt: Date.now(), stale: false };
    } catch (error) {
      if (previous) return { ...previous, stale: true };
      throw error instanceof AltUnavailable
        ? error
        : new AltUnavailable(`${source} is unavailable right now.`);
    }
  })().finally(() => inflight.delete(id));
  inflight.set(id, task as Promise<Cached<unknown>>);
  return task;
}
