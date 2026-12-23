import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { settings, traces } from "@repo/llm-core/schema";
import { and, eq, inArray, lt } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { logError } from "./log";

export type Database = NodePgDatabase;

export const LOCKS = {
  migrate: 0x6c6c6d01,
  instance: 0x6c6c6d02,
  evalRun: 0x6c6c6d03,
} as const;

export const INSTANCE_ID_LENGTH = 8;
const ORPHAN_AGE_MS = 30_000;

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5000,
    query_timeout: 30_000,
  });
  pool.on("error", (error) => logError("idle database connection", error));
  return pool;
}

export function createDatabase(client: pg.Pool | pg.Client): Database {
  return drizzle(client);
}

/** A connection of its own, for session advisory locks. Reconnects on demand. */
export class LockSession {
  private client: Promise<pg.Client> | null = null;
  private closed = false;

  constructor(
    private readonly connectionString: string,
    private readonly onConnect?: (client: pg.Client) => Promise<void>,
  ) {}

  connect(): Promise<pg.Client> {
    if (this.closed) return Promise.reject(new Error("lock session closed"));
    if (this.client) return this.client;
    const client = new pg.Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 5000,
      query_timeout: 30_000,
      keepAlive: true,
    });
    const attempt: Promise<pg.Client> = this.open(client);
    this.client = attempt;
    // Only its own slot: a late event must not discard a newer connection.
    const drop = () => {
      if (this.client === attempt) this.client = null;
    };
    client.on("error", (error) => {
      drop();
      logError("lock connection", error);
      void client.end().catch(() => {});
    });
    client.on("end", drop);
    attempt.catch(() => {
      drop();
      void client.end().catch(() => {});
    });
    return attempt;
  }

  private async open(client: pg.Client): Promise<pg.Client> {
    await client.connect();
    await this.onConnect?.(client);
    return client;
  }

  /** True while the connection holding the locks still answers. */
  async alive(): Promise<boolean> {
    const current = this.client;
    if (!current) return false;
    let client: pg.Client | undefined;
    try {
      client = await current;
      await client.query("select 1");
      return true;
    } catch {
      if (this.client === current) this.client = null;
      void client?.end().catch(() => {});
      return false;
    }
  }

  async tryLock(namespace: number, key: string): Promise<boolean> {
    const client = await this.connect();
    const result = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1, hashtext($2)) as locked",
      [namespace, key],
    );
    return result.rows[0]?.locked === true;
  }

  async unlock(namespace: number, key: string): Promise<void> {
    if (!this.client) return;
    const client = await this.client;
    await client.query("select pg_advisory_unlock($1, hashtext($2))", [
      namespace,
      key,
    ]);
  }

  async close(): Promise<void> {
    this.closed = true;
    const current = this.client;
    this.client = null;
    await current?.then((client) => client.end()).catch(() => {});
  }
}

function migrationsFolder(): string {
  // The image puts them beside dist/; the second path serves src/ and a local
  // dist/, which sit at the same depth in the repo.
  const candidates = ["../drizzle", "../../../packages/llm-core/drizzle"];
  for (const candidate of candidates) {
    const folder = resolve(import.meta.dir, candidate);
    if (existsSync(resolve(folder, "meta/_journal.json"))) return folder;
  }
  throw new Error("drizzle migrations folder not found");
}

export async function prepareDatabase(connectionString: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => logError("migration connection", error));
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1, 0)", [LOCKS.migrate]);
    const db = createDatabase(client);
    await migrate(db, { migrationsFolder: migrationsFolder() });
    await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  } finally {
    await client.end();
  }
}

/**
 * A trace id starts with the id of the process that made it, and each process
 * holds an advisory lock on its own id, so a free lock means a dead owner.
 */
export async function recoverOrphans(
  db: Database,
  session: LockSession,
  instanceId: string,
): Promise<void> {
  const cutoff = new Date(Date.now() - ORPHAN_AGE_MS);
  const open = inArray(traces.status, ["queued", "running"]);
  const stale = await db
    .select({ id: traces.id })
    .from(traces)
    .where(and(open, lt(traces.startedAt, cutoff)));

  const owners = new Map<string, string[]>();
  for (const { id } of stale) {
    const owner = id.slice(3, 3 + INSTANCE_ID_LENGTH);
    if (owner === instanceId) continue;
    owners.set(owner, [...(owners.get(owner) ?? []), id]);
  }

  for (const [owner, ids] of owners) {
    if (!(await session.tryLock(LOCKS.instance, owner))) continue;
    try {
      const finishedAt = new Date();
      for (const id of ids) {
        await db
          .update(traces)
          .set({
            status: "error",
            errorType: "gateway_restarted",
            errorMessage: "The gateway restarted while this request was live",
            finishedAt,
          })
          .where(and(eq(traces.id, id), open));
      }
    } finally {
      await session.unlock(LOCKS.instance, owner);
    }
  }
}
