import { RedisClient, SQL } from "bun";
import { MongoClient } from "mongodb";

import { type FetchLike, httpProbe, type Probe, runProbe } from "../probes";

export interface EnginePinger {
  ping(): Promise<void>;
  close(): Promise<void>;
}

export const ENGINE_TIMEOUT_MS = 3_000;
export const ENGINE_BUDGET_MS = 500;

/** The engine decides what "answered" means; this only bounds and times it. */
export function pingProbe(
  pinger: Pick<EnginePinger, "ping">,
  timeoutMs: number = ENGINE_TIMEOUT_MS,
): Probe {
  return () =>
    runProbe(timeoutMs, async () => {
      await pinger.ping();
      return { kind: "ok" };
    });
}

/**
 * Every pinger builds its client on first use and keeps it. A credential that
 * is not readable yet fails that sample only, so a late-provisioned role is
 * picked up without a restart. `invalidate` closes and drops the client so the
 * next sample builds a fresh one; a client whose creation fails after it was
 * constructed is closed by `create` itself.
 */
function lazy<T extends { close(): unknown }>(
  create: () => Promise<T>,
): {
  get(): Promise<T>;
  invalidate(): Promise<void>;
  close(): Promise<void>;
} {
  let pending: Promise<T> | null = null;
  const drop = async (): Promise<void> => {
    const current = pending;
    pending = null;
    if (current) {
      const client = await current.catch(() => null);
      await Promise.resolve(client?.close()).catch(() => undefined);
    }
  };
  return {
    get() {
      pending ??= create().catch((error: unknown) => {
        pending = null;
        throw error;
      });
      return pending;
    },
    invalidate: drop,
    close: drop,
  };
}

export interface PostgresClientLike {
  (strings: TemplateStringsArray): PromiseLike<unknown>;
  close(): unknown;
}
export interface MongoClientLike {
  connect(): Promise<unknown>;
  db(name: string): { command(command: { ping: 1 }): Promise<unknown> };
  close(): Promise<unknown>;
}
export interface RedisClientLike {
  connect(): Promise<unknown>;
  ping(): Promise<string>;
  close(): unknown;
}

/** The factories exist so a test can hand in fake clients; production builds the real ones. */
export function postgresPinger(
  readUrl: () => Promise<string>,
  createSql: (url: string) => PostgresClientLike = (url) =>
    new SQL(url, {
      max: 1,
      connectionTimeout: ENGINE_TIMEOUT_MS / 1_000,
      idleTimeout: 0,
    }),
): EnginePinger {
  const client = lazy(async () => createSql(await readUrl()));
  return {
    async ping() {
      const sql = await client.get();
      try {
        await sql`select 1`;
      } catch (error) {
        await client.invalidate();
        throw error;
      }
    },
    close: client.close,
  };
}

export function mongoPinger(
  readUrl: () => Promise<string>,
  createMongo: (url: string) => MongoClientLike = (url) =>
    new MongoClient(url, {
      maxPoolSize: 1,
      serverSelectionTimeoutMS: ENGINE_TIMEOUT_MS,
      connectTimeoutMS: ENGINE_TIMEOUT_MS,
      socketTimeoutMS: ENGINE_TIMEOUT_MS * 2,
    }),
): EnginePinger {
  const client = lazy(async () => {
    const mongo = createMongo(await readUrl());
    try {
      await mongo.connect();
    } catch (error) {
      await mongo.close().catch(() => undefined);
      throw error;
    }
    return mongo;
  });
  return {
    async ping() {
      const mongo = await client.get();
      try {
        await mongo.db("admin").command({ ping: 1 });
      } catch (error) {
        await client.invalidate();
        throw error;
      }
    },
    close: client.close,
  };
}

export function redisPinger(
  readUrl: () => Promise<string>,
  createRedis: (url: string) => RedisClientLike = (url) =>
    new RedisClient(url, {
      connectionTimeout: ENGINE_TIMEOUT_MS,
      autoReconnect: true,
      enableOfflineQueue: false,
    }),
): EnginePinger {
  const client = lazy(async () => {
    const redis = createRedis(await readUrl());
    try {
      await redis.connect();
    } catch (error) {
      redis.close();
      throw error;
    }
    return redis;
  });
  return {
    async ping() {
      const redis = await client.get();
      try {
        const reply = await redis.ping();
        if (reply !== "PONG") throw new Error("Redis did not answer PONG");
      } catch (error) {
        // Bun stops reconnecting after its retries are spent, so a client that
        // outlived a long outage never recovers; build a new one.
        await client.invalidate();
        throw error;
      }
    },
    close: client.close,
  };
}

/** Meilisearch `/health`, mongot `/ready`, picron's health route: any 2xx. */
export function readyProbe(
  url: string,
  fetchImplementation?: FetchLike,
): Probe {
  return httpProbe(
    url,
    { timeoutMs: ENGINE_TIMEOUT_MS, budgetMs: ENGINE_BUDGET_MS },
    300,
    fetchImplementation,
  );
}
