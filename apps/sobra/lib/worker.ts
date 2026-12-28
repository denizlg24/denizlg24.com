import { sql } from "drizzle-orm";

import { db, locks } from "@/db";
import { members } from "@/db/schema";
import { pruneAlerts } from "@/lib/alerts";
import { dueConnections, syncConnection } from "@/lib/bank/sync";
import { reason } from "@/lib/log";
import { findMember } from "@/lib/members";
import { todayIn } from "@/lib/money/dates";
import { recheckQuietly, settleQuietly } from "@/lib/refresh";

const TICK_MS = 60_000;
const ALERTS_EVERY_TICKS = 30;

async function syncDue() {
  const changed = new Set<string>();
  for (const { id, subject } of await dueConnections()) {
    const member = await findMember(subject);
    if (!member) continue;
    const { status } = await syncConnection(id, todayIn(member.timezone));
    if (status !== "busy") changed.add(subject);
  }
  for (const subject of changed) await settleQuietly(subject);
}

/** Bills come due and access runs out on days when nothing is synced. */
async function lookAround() {
  for (const { subject } of await db.select().from(members)) {
    await recheckQuietly([subject]);
  }
  await pruneAlerts();
}

let ticks = 0;

export async function tick(): Promise<void> {
  await locks.transaction(async (tx) => {
    await tx.execute(sql`set local idle_in_transaction_session_timeout = 0`);
    // One instance works at a time, across the overlap of a deploy.
    const { rows } = await tx.execute<{ mine: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended('sobra:worker', 0)) as mine`,
    );
    if (!rows[0]?.mine) return;
    await syncDue();
    if (ticks % ALERTS_EVERY_TICKS === 0) await lookAround();
    ticks += 1;
  });
}

const held = globalThis as typeof globalThis & { sobraWorker?: true };

/** Next can load this module twice under `next dev`. */
export function startWorker() {
  if (held.sobraWorker) return;
  held.sobraWorker = true;
  const run = () => {
    tick()
      .catch((error: unknown) => console.error("[worker]", reason(error)))
      .finally(() => setTimeout(run, TICK_MS));
  };
  setTimeout(run, 3_000);
}
