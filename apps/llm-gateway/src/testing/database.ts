import { randomBytes } from "node:crypto";
import type { TraceStatus } from "@repo/llm-core/contract";
import { generateKey } from "@repo/llm-core/keys";
import * as schema from "@repo/llm-core/schema";
import { and, eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { poll } from "./poll";

export const databaseUrl = process.env.LLMS_TEST_DATABASE_URL;

export interface TestDatabase {
  readonly url: string;
  readonly orm: NodePgDatabase<typeof schema>;
  readonly pool: pg.Pool;
  /** Drops the database, cutting off whoever is still connected. */
  drop(): Promise<void>;
}

async function asAdmin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** A database of its own, empty: the gateway under test migrates it. */
export async function createDatabase(): Promise<TestDatabase> {
  if (!databaseUrl) throw new Error("LLMS_TEST_DATABASE_URL is not set");
  const name = `llms_test_${randomBytes(6).toString("hex")}`;
  await asAdmin(`CREATE DATABASE "${name}"`);
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.href, max: 3 });
  pool.on("error", () => {});
  let dropped: Promise<void> | undefined;
  return {
    url: url.href,
    pool,
    orm: drizzle(pool, { schema }),
    drop() {
      const dropping =
        dropped ??
        pool
          .end()
          .then(() =>
            asAdmin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
          );
      dropped = dropping;
      return dropping;
    },
  };
}

type KeyRow = typeof schema.apiKeys.$inferInsert;
type ModelRow = typeof schema.models.$inferInsert;
export type TraceRow = typeof schema.traces.$inferSelect;
export type UsageWindow = "minute" | "day" | "month";

export interface SeededKey {
  id: string;
  name: string;
  secret: string;
}

let sequence = 0;
export const unique = (prefix: string) => {
  sequence += 1;
  return `${prefix}-${sequence}-${randomBytes(3).toString("hex")}`;
};

export async function seedKey(
  db: TestDatabase,
  overrides: Partial<Omit<KeyRow, "hash" | "prefix">> = {},
): Promise<SeededKey> {
  const { secret, hash, prefix } = generateKey();
  const [row] = await db.orm
    .insert(schema.apiKeys)
    .values({ name: unique("key"), ...overrides, hash, prefix })
    .returning({ id: schema.apiKeys.id, name: schema.apiKeys.name });
  if (!row) throw new Error("The key was not inserted");
  return { ...row, secret };
}

export async function seedModel(
  db: TestDatabase,
  row: Partial<ModelRow> & Pick<ModelRow, "upstreamUrl">,
): Promise<typeof schema.models.$inferSelect> {
  const id = row.id ?? unique("model");
  const [model] = await db.orm
    .insert(schema.models)
    .values({
      upstreamModel: `up/${id}.gguf`,
      contextWindow: 100_000,
      ...row,
      id,
    })
    .returning();
  if (!model) throw new Error("The model was not inserted");
  return model;
}

export interface SeededPrompt {
  id: string;
  name: string;
}

export async function seedPrompt(
  db: TestDatabase,
  versions: Pick<
    typeof schema.promptVersions.$inferInsert,
    "messages" | "params"
  >[],
  productionVersion: number | null,
): Promise<SeededPrompt> {
  const name = unique("prompt");
  const [prompt] = await db.orm
    .insert(schema.prompts)
    .values({ name, latestVersion: versions.length, productionVersion })
    .returning({ id: schema.prompts.id });
  if (!prompt) throw new Error("The prompt was not inserted");
  await db.orm.insert(schema.promptVersions).values(
    versions.map((version, index) => ({
      ...version,
      promptId: prompt.id,
      version: index + 1,
    })),
  );
  return { id: prompt.id, name };
}

/** Start of the UTC window `offset` windows after the one holding `at`. */
export function windowStart(window: UsageWindow, at: Date, offset = 0): Date {
  const [y, m, d] = [at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()];
  if (window === "month") return new Date(Date.UTC(y, m + offset, 1));
  if (window === "day") return new Date(Date.UTC(y, m, d + offset));
  return new Date(
    Date.UTC(y, m, d, at.getUTCHours(), at.getUTCMinutes() + offset),
  );
}

/** Marks usage in this window and the next, so a rollover changes nothing. */
export async function seedUsage(
  db: TestDatabase,
  keyId: string,
  window: UsageWindow,
  used: { requests?: number; tokens?: number },
): Promise<void> {
  const now = new Date();
  await db.orm.insert(schema.usageCounters).values(
    [0, 1].map((offset) => ({
      keyId,
      window,
      windowStart: windowStart(window, now, offset),
      requests: used.requests ?? 0,
      tokens: used.tokens ?? 0,
    })),
  );
}

export async function usageOf(
  db: TestDatabase,
  keyId: string,
  window: UsageWindow,
): Promise<{ requests: number; tokens: number }> {
  const rows = await db.orm
    .select()
    .from(schema.usageCounters)
    .where(
      and(
        eq(schema.usageCounters.keyId, keyId),
        eq(schema.usageCounters.window, window),
      ),
    );
  return {
    requests: rows.reduce((sum, row) => sum + row.requests, 0),
    tokens: rows.reduce((sum, row) => sum + row.tokens, 0),
  };
}

/** Waits out the end of a minute when fewer than `seconds` of it are left. */
export async function roomInMinute(seconds = 5): Promise<void> {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < seconds * 1000) await Bun.sleep(left + 50);
}

const FINAL: TraceStatus[] = ["ok", "error", "cancelled", "rejected"];
export const isFinal = (trace: TraceRow) => FINAL.includes(trace.status);

export async function readTrace(
  db: TestDatabase,
  id: string,
): Promise<TraceRow | null> {
  const [row] = await db.orm
    .select()
    .from(schema.traces)
    .where(eq(schema.traces.id, id));
  return row ?? null;
}

export async function finalTrace(
  db: TestDatabase,
  id: string,
): Promise<TraceRow> {
  return poll(`trace ${id} to reach a final state`, async () => {
    const trace = await readTrace(db, id);
    return trace && isFinal(trace) ? trace : null;
  });
}

export async function tracesOf(
  db: TestDatabase,
  keyId: string,
): Promise<TraceRow[]> {
  return db.orm
    .select()
    .from(schema.traces)
    .where(eq(schema.traces.keyId, keyId))
    .orderBy(schema.traces.startedAt);
}

/** The key's traces once there are `count` and all of them are final. */
export async function finalTracesOf(
  db: TestDatabase,
  keyId: string,
  count: number,
): Promise<TraceRow[]> {
  return poll(`${count} finished traces`, async () => {
    const rows = await tracesOf(db, keyId);
    return rows.length >= count && rows.every(isFinal) ? rows : null;
  });
}

export async function readPayload(db: TestDatabase, traceId: string) {
  const [row] = await db.orm
    .select()
    .from(schema.tracePayloads)
    .where(eq(schema.tracePayloads.traceId, traceId));
  return row ?? null;
}

export async function readSpans(db: TestDatabase, traceId: string) {
  return db.orm
    .select()
    .from(schema.spans)
    .where(eq(schema.spans.traceId, traceId))
    .orderBy(schema.spans.offsetMs);
}
