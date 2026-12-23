import { sql } from "drizzle-orm";
import type { ConfigCache } from "./config";
import type { Database } from "./db";

const BATCH = 1000;
const DAY_MS = 86_400_000;

export async function applyRetention(
  db: Database,
  config: ConfigCache,
  stopped: () => boolean,
): Promise<void> {
  const settings = await config.settings();
  const before = (days: number) =>
    new Date(Date.now() - days * DAY_MS).toISOString();
  const expired = [
    {
      table: "trace_payloads",
      where: sql`created_at < ${before(settings.payloadRetentionDays)}`,
    },
    {
      table: "traces",
      where: sql`started_at < ${before(settings.traceRetentionDays)}`,
    },
    {
      table: "samples",
      where: sql`at < ${before(settings.sampleRetentionDays)}`,
    },
    {
      table: "usage_counters",
      where: sql`"window" = 'minute' and window_start < ${before(2)}`,
    },
  ];
  for (const { table, where } of expired) {
    const name = sql.identifier(table);
    let deleted = BATCH;
    while (deleted === BATCH && !stopped()) {
      const result = await db.execute(
        sql`delete from ${name} where ctid in (select ctid from ${name} where ${where} limit ${BATCH})`,
      );
      deleted = result.rowCount ?? 0;
    }
  }
}
