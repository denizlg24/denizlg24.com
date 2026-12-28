import { eq, sql } from "drizzle-orm";

import { db, locks } from "@/db";
import { connections, type MemberRow } from "@/db/schema";
import { refreshAlerts } from "@/lib/alerts";
import type { Attended } from "@/lib/bank/enable-banking";
import { isSyncing, type SyncOutcome, syncConnection } from "@/lib/bank/sync";
import { categorise } from "@/lib/ledger/categorise";
import { askForBills, saveBills } from "@/lib/ledger/detect";
import { fillBase } from "@/lib/ledger/rates";
import { linkTransfers, reconcileRecurring } from "@/lib/ledger/reconcile";
import { renameShops } from "@/lib/ledger/rename";
import { reason } from "@/lib/log";
import { findMember } from "@/lib/members";
import { todayIn } from "@/lib/money/dates";

const queues = new Map<string, Promise<void>>();

/** One at a time per member: two passes would find the same bill twice. */
function inTurn(subject: string, work: () => Promise<void>): Promise<void> {
  const next = (queues.get(subject) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() =>
      locks.transaction(async (tx) => {
        // Idle while the work runs on other connections, which the server
        // would otherwise end after a minute, dropping the lock with it.
        await tx.execute(
          sql`set local idle_in_transaction_session_timeout = 0`,
        );
        // Held for the pass, against another instance during a deploy.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`refresh:${subject}`}, 0))`,
        );
        await work();
      }),
    );
  queues.set(subject, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (queues.get(subject) === next) queues.delete(subject);
    });
  return next;
}

/**
 * Everything that follows from new payments, in the order each step needs:
 * values, moves between accounts, places, bills, then what is worth saying.
 */
export async function settle(subject: string): Promise<void> {
  await inTurn(subject, async () => {
    const member = await findMember(subject);
    if (!member) return;
    // Half a ledger looks like spending. Whoever finishes last settles.
    if (await isSyncing(subject)) return;
    const today = todayIn(member.timezone);
    await renameShops(subject);
    await fillBase(subject, today);
    await linkTransfers(subject, today);
    await categorise(subject, today);
    await reconcileRecurring(subject, today);
    await refreshAlerts(member);
  });
}

/** After the answer has gone out, when there is nobody left to tell. */
export async function settleQuietly(subject: string): Promise<void> {
  await settle(subject).catch((error: unknown) =>
    console.error("[settle]", reason(error)),
  );
}

/**
 * Looks for bills and salaries the rules miss, for the member to confirm, and
 * says how many there were. Null while a bank is still being read.
 */
export async function findBills(member: MemberRow): Promise<number | null> {
  const { subject } = member;
  if (await isSyncing(subject)) return null;
  const today = todayIn(member.timezone);
  await inTurn(subject, () => renameShops(subject));
  // Asked outside the queue, which a slow model would hold up.
  const rules = await askForBills(subject, today);
  let saved = 0;
  await inTurn(subject, async () => {
    saved = await saveBills(subject, rules);
  });
  // What was found is saved, whatever becomes of the rest.
  await settleQuietly(subject);
  return saved;
}

/** Alerts alone: bills come due on days when nothing else changes. */
export async function recheck(subject: string): Promise<void> {
  await inTurn(subject, async () => {
    const member = await findMember(subject);
    if (member) await refreshAlerts(member);
  });
}

export async function recheckQuietly(subjects: readonly string[]) {
  for (const subject of subjects) {
    await recheck(subject).catch((error: unknown) =>
      console.error("[alerts]", reason(error)),
    );
  }
}

export async function syncMember(
  member: MemberRow,
  attended: Attended | null,
): Promise<SyncOutcome[]> {
  const mine = await db
    .select({ id: connections.id })
    .from(connections)
    .where(eq(connections.subject, member.subject));
  const today = todayIn(member.timezone);
  const outcomes = await Promise.all(
    mine.map(({ id }) => syncConnection(id, today, attended)),
  );
  return outcomes;
}
