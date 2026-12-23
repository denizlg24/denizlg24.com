import "server-only";
import { DEFAULT_SETTINGS, type Settings } from "@repo/llm-core/contract";
import { eq, sql } from "drizzle-orm";
import { connection } from "next/server";
import { cache } from "react";
import { db, rows, settings } from "./db";

export const loadSettings = cache(async (): Promise<Settings> => {
  await connection();
  const [row] = await db().select().from(settings).where(eq(settings.id, 1));
  if (!row) return DEFAULT_SETTINGS;
  return {
    paused: row.paused,
    payloadRetentionDays: row.payloadRetentionDays,
    traceRetentionDays: row.traceRetentionDays,
    sampleRetentionDays: row.sampleRetentionDays,
  };
});

export type TableSize = { name: string; bytes: number; rows: number };

export function loadTableSizes(): Promise<TableSize[]> {
  return rows<TableSize>(sql`
    select c.relname as "name", pg_total_relation_size(c.oid)::float8 as "bytes",
      greatest(c.reltuples, 0)::float8 as "rows"
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
      and c.relname in ('traces', 'trace_payloads', 'spans', 'samples', 'usage_counters')
    order by 2 desc`);
}
