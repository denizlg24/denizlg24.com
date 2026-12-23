import "server-only";
import type { ApiKeyInput } from "@repo/llm-core/contract";
import { asc, eq, sql } from "drizzle-orm";
import { connection } from "next/server";
import { cache } from "react";
import { apiKeys, db, epochMs, rows, traces, usageCounters } from "./db";
import type { KeyRow, KeyUsage } from "./key-model";
import { DAY } from "./range";

const COLUMNS = {
  id: apiKeys.id,
  name: apiKeys.name,
  prefix: apiKeys.prefix,
  enabled: apiKeys.enabled,
  revokedAt: sql<number | null>`${epochMs(apiKeys.revokedAt)}`,
  expiresAt: sql<number | null>`${epochMs(apiKeys.expiresAt)}`,
  models: apiKeys.models,
  capture: apiKeys.capture,
  priority: apiKeys.priority,
  requestsPerMinute: apiKeys.requestsPerMinute,
  tokensPerMinute: apiKeys.tokensPerMinute,
  requestsPerDay: apiKeys.requestsPerDay,
  tokensPerDay: apiKeys.tokensPerDay,
  tokensPerMonth: apiKeys.tokensPerMonth,
  maxConcurrent: apiKeys.maxConcurrent,
  maxInputTokens: apiKeys.maxInputTokens,
  maxOutputTokens: apiKeys.maxOutputTokens,
  tags: apiKeys.tags,
  notes: apiKeys.notes,
  lastUsedAt: sql<number | null>`${epochMs(apiKeys.lastUsedAt)}`,
  createdAt: epochMs(apiKeys.createdAt),
};

const NO_USAGE: KeyUsage = {
  minute: { requests: 0, tokens: 0 },
  day: { requests: 0, tokens: 0 },
  month: { requests: 0, tokens: 0 },
  live: 0,
};

/** The gateway's own counters for the window that is open now. */
async function loadUsage(): Promise<Map<string, KeyUsage>> {
  const [counters, live] = await Promise.all([
    rows<{
      keyId: string;
      window: "minute" | "day" | "month";
      requests: number;
      tokens: number;
    }>(sql`
      select ${usageCounters.keyId} as "keyId", ${usageCounters.window} as "window",
        ${usageCounters.requests}::float8 as "requests", ${usageCounters.tokens}::float8 as "tokens"
      from ${usageCounters}
      where (${usageCounters.window}, ${usageCounters.windowStart}) in (
        ('minute', date_trunc('minute', now())),
        ('day', date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'),
        ('month', date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'))`),
    rows<{ keyId: string; live: number }>(sql`
      select ${traces.keyId}::text as "keyId", count(*)::int as "live" from ${traces}
      where ${traces.status} in ('queued', 'running') and ${traces.keyId} is not null group by 1`),
  ]);
  const usage = new Map<string, KeyUsage>();
  const of = (id: string) => {
    const found = usage.get(id) ?? structuredClone(NO_USAGE);
    usage.set(id, found);
    return found;
  };
  for (const row of counters)
    of(row.keyId)[row.window] = { requests: row.requests, tokens: row.tokens };
  for (const row of live) of(row.keyId).live = row.live;
  return usage;
}

export const loadKeys = cache(async (): Promise<KeyRow[]> => {
  await connection();
  const [found, usage] = await Promise.all([
    db().select(COLUMNS).from(apiKeys).orderBy(asc(apiKeys.name)),
    loadUsage(),
  ]);
  return found.map((key) => ({ ...key, usage: usage.get(key.id) ?? NO_USAGE }));
});

export async function loadKey(id: string): Promise<KeyRow | null> {
  return (await loadKeys()).find((key) => key.id === id) ?? null;
}

/** Tokens per day of the last two weeks, for the list's sparkline. */
export async function loadKeyTrends(
  now: number,
): Promise<Map<string, number[]>> {
  const today = Math.floor(now / DAY);
  const found = await rows<{ keyId: string; day: number; tokens: number }>(sql`
    select ${usageCounters.keyId}::text as "keyId",
      floor(extract(epoch from ${usageCounters.windowStart}) / 86400)::int as "day",
      ${usageCounters.tokens}::float8 as "tokens"
    from ${usageCounters} where ${usageCounters.window} = 'day'
      and ${usageCounters.windowStart} > now() - interval '14 days'`);
  const trends = new Map<string, number[]>();
  for (const row of found) {
    const trend = trends.get(row.keyId) ?? new Array<number>(14).fill(0);
    const index = row.day - (today - 13);
    if (index >= 0 && index < 14) trend[index] = row.tokens;
    trends.set(row.keyId, trend);
  }
  return trends;
}

/** The stored key as the contract's input, for a patch to merge into. */
export function keyInput(row: typeof apiKeys.$inferSelect): ApiKeyInput {
  return {
    name: row.name,
    models: row.models,
    capture: row.capture,
    priority: row.priority,
    expiresAt: row.expiresAt,
    tags: row.tags,
    notes: row.notes,
    requestsPerMinute: row.requestsPerMinute,
    tokensPerMinute: row.tokensPerMinute,
    requestsPerDay: row.requestsPerDay,
    tokensPerDay: row.tokensPerDay,
    tokensPerMonth: row.tokensPerMonth,
    maxConcurrent: row.maxConcurrent,
    maxInputTokens: row.maxInputTokens,
    maxOutputTokens: row.maxOutputTokens,
  };
}

export async function loadKeyTags(): Promise<string[]> {
  const found = await rows<{ tag: string }>(
    sql`select distinct unnest(${apiKeys.tags}) as "tag" from ${apiKeys} order by 1`,
  );
  return found.map((row) => row.tag);
}

export async function keyExists(id: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(eq(apiKeys.id, id));
  return row !== undefined;
}
