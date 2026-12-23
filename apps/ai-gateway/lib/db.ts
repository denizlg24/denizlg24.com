import "server-only";
import * as schema from "@repo/llm-core/schema";
import { type SQL, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type QueryResultRow } from "pg";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

let instance: Db | undefined;

export function db(): Db {
  if (instance) return instance;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not configured");
  const pool = new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 20_000,
    application_name: "ai-gateway",
  });
  // An idle connection the server drops is an `error` event, fatal unhandled.
  pool.on("error", (error) => console.error("Postgres pool", error.message));
  instance = drizzle(pool, { schema });
  return instance;
}

/** Rows of a hand-written aggregate; cast every column in the SQL itself. */
export async function rows<T extends Record<string, unknown>>(
  query: SQL,
): Promise<(T extends QueryResultRow ? T : QueryResultRow)[]> {
  return (await db().execute<T>(query)).rows;
}

export const epochMs = (column: SQL | { getSQL(): SQL }) =>
  sql<number>`(extract(epoch from ${column}) * 1000)::float8`;

export const { apiKeys, auditEvents, datasetItems, datasets } = schema;
export const { evalResults, evalRuns, modelRevisions, models } = schema;
export const { promptVersions, prompts, samples, scores, settings } = schema;
export const { spans, tracePayloads, traces, usageCounters } = schema;
