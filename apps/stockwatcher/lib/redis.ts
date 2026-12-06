import "server-only";
import { Redis } from "ioredis";
import type { z } from "zod";

/**
 * Shared cache and counters in Redis (`REDIS_URL`, a Forge binding), so every
 * container and the worker see the same entries. A cloud Redis account may
 * only touch keys under `<database name>:` (`proj_stockwatcher:`), so
 * `REDIS_KEY_PREFIX` names it and ioredis prepends it to every key; the URL's
 * username is only a fallback, equal to it for resources Forge provisions. Without
 * `REDIS_URL`, or while Redis is unreachable, everything falls back to
 * process memory: slower and per container, never an error.
 */
let client: Redis | null | undefined;

function redis(): Redis | null {
  if (client !== undefined) return client;
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    client = null;
    return client;
  }
  const user = decodeURIComponent(new URL(url).username);
  const prefix = process.env.REDIS_KEY_PREFIX?.trim() || user;
  client = new Redis(url, {
    keyPrefix: prefix && prefix !== "default" ? `${prefix}:` : undefined,
    lazyConnect: false,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 3_000,
    commandTimeout: 2_000,
    protocol: 2,
  });
  client.on("error", (error: Error) =>
    console.warn("Stockwatcher redis", error.message.slice(0, 200)),
  );
  return client;
}

const ready = () => {
  const r = redis();
  return r && r.status === "ready" ? r : null;
};

const memory = new Map<string, { value: string; expires: number }>();
const MEMORY_MAX = 5_000;

function memoryGet(key: string) {
  const hit = memory.get(key);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    memory.delete(key);
    return null;
  }
  return hit.value;
}

function memorySet(key: string, value: string, ttlMs: number) {
  if (memory.size >= MEMORY_MAX) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(key, { value, expires: Date.now() + ttlMs });
}

export async function cacheGet<S extends z.ZodType>(
  key: string,
  schema: S,
): Promise<z.infer<S> | null> {
  const r = ready();
  const raw = r ? await r.get(key).catch(() => memoryGet(key)) : memoryGet(key);
  if (raw === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlMs: number) {
  const raw = JSON.stringify(value);
  if (raw === undefined) return;
  const ms = Math.max(1, Math.round(ttlMs));
  const r = ready();
  if (r) {
    const ok = await r
      .set(key, raw, "PX", ms)
      .then(() => true)
      .catch(() => false);
    if (ok) return;
  }
  memorySet(key, raw, ms);
}

export async function cacheDelete(key: string) {
  memory.delete(key);
  await ready()
    ?.del(key)
    .catch(() => 0);
}

const inflight = new Map<string, Promise<unknown>>();

/**
 * Read-through: the cached value when present, otherwise `load()`, stored
 * for `ttlMs` (or for `ttlFor(value)` when the lifetime depends on the
 * answer). Concurrent callers in one process share a load.
 */
export async function remember<S extends z.ZodType>(options: {
  key: string;
  ttlMs: number;
  schema: S;
  load: () => Promise<z.infer<S>>;
  ttlFor?: (value: z.infer<S>) => number;
}): Promise<z.infer<S>> {
  const { key, ttlMs, schema, load, ttlFor } = options;
  const hit = await cacheGet(key, schema);
  if (hit !== null) return hit;
  const running = inflight.get(key);
  if (running) return running as Promise<z.infer<S>>;
  const task = (async () => {
    const value = await load();
    await cacheSet(key, value, ttlFor ? ttlFor(value) : ttlMs);
    return value;
  })().finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

const windows = new Map<string, number[]>();

/**
 * Fixed-window limiter shared across containers: true while `key` has made
 * fewer than `limit` calls in the current window of `windowMs`.
 */
export async function allow(key: string, limit: number, windowMs: number) {
  const r = ready();
  if (r) {
    const bucket = `rate:${key}:${Math.floor(Date.now() / windowMs)}`;
    const count = await r
      .multi()
      .incr(bucket)
      .pexpire(bucket, windowMs)
      .exec()
      .then((replies) => {
        const first = replies?.[0]?.[1];
        return typeof first === "number" ? first : null;
      })
      .catch(() => null);
    if (count !== null) return count <= limit;
  }
  const now = Date.now();
  const recent = (windows.get(key) ?? []).filter((at) => now - at < windowMs);
  if (recent.length >= limit) {
    windows.set(key, recent);
    return false;
  }
  recent.push(now);
  windows.set(key, recent);
  return true;
}

export const redisConfigured = () => redis() !== null;
