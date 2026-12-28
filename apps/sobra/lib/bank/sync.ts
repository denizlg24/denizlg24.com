import { and, eq, gt, isNull, lt, lte, min, or, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  type AccountRow,
  accounts,
  type ConnectionRow,
  connections,
  payments,
} from "@/db/schema";
import { reason } from "@/lib/log";
import { addDays } from "@/lib/money/dates";
import { shopName } from "@/lib/money/identity";
import { type Incoming, planIngest } from "@/lib/money/ingest";
import {
  type Attended,
  BankError,
  fetchBalance,
  fetchTransactions,
} from "./enable-banking";

/** Banks book late and correct themselves, so each sync looks back this far. */
const OVERLAP_DAYS = 6;
/** What banks must allow a day with nobody present, one of them kept back. */
const UNATTENDED_A_DAY = 3;
const EVERY_HOURS = 7;
const CLAIM_MINUTES = 15;
/** Most banks refuse more than 90 days without a fresh sign-in. */
export const LOOK_BACK_DAYS = 85;
const FAR_AHEAD = "9999-12-31";

const fromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000);

/** Writes a bank's answer for one account. Returns how many payments are new. */
export async function ingest(input: {
  account: Pick<AccountRow, "id" | "subject">;
  incoming: readonly Incoming[];
  window: { from: string; to: string } | null;
}): Promise<number> {
  const { account, incoming, window } = input;
  return db.transaction(async (tx) => {
    // Two syncs of one account would each insert what the other has not seen.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${account.id}, 0))`,
    );
    const stored = await tx
      .select({
        id: payments.id,
        providerId: payments.providerId,
        contentKey: payments.contentKey,
        state: payments.state,
        date: payments.date,
        amountMinor: payments.amountMinor,
        currency: payments.currency,
        shopKey: payments.shopKey,
        detail: payments.detail,
        renamed: payments.renamed,
        categorySource: payments.categorySource,
      })
      .from(payments)
      .where(
        and(eq(payments.accountId, account.id), eq(payments.origin, "bank")),
      );
    // An answer from the beginning speaks for every day since its oldest.
    const oldest = incoming.map((row) => row.date).sort()[0];
    const plan = planIngest({
      incoming,
      stored,
      window: window ?? (oldest ? { from: oldest, to: FAR_AHEAD } : null),
    });

    for (const { id, row } of plan.update) {
      const before = stored.find((candidate) => candidate.id === id);
      await tx
        .update(payments)
        .set({
          state: row.state,
          date: row.date,
          amountMinor: row.amountMinor,
          detail: row.detail,
          providerId: row.providerId,
          ...(before && before.shopKey !== row.shopKey
            ? {
                shopKey: row.shopKey,
                ...(before.renamed
                  ? {}
                  : { shop: shopName(row.party ?? row.detail) }),
                // Placed under the old name; the new one may belong elsewhere.
                ...(before.categorySource === "user"
                  ? {}
                  : { categoryId: null, categorySource: null }),
              }
            : {}),
          ...(before?.amountMinor !== row.amountMinor ||
          before.date !== row.date
            ? { baseMinor: null }
            : {}),
        })
        .where(eq(payments.id, id));
    }
    for (let index = 0; index < plan.insert.length; index += 500) {
      await tx.insert(payments).values(
        plan.insert.slice(index, index + 500).map((row) => ({
          subject: account.subject,
          accountId: account.id,
          origin: "bank" as const,
          state: row.state,
          date: row.date,
          amountMinor: row.amountMinor,
          currency: row.currency,
          shop: shopName(row.party ?? row.detail),
          shopKey: row.shopKey,
          detail: row.detail,
          providerId: row.providerId,
          contentKey: row.contentKey,
        })),
      );
    }
    for (const id of plan.gone) {
      await tx
        .update(payments)
        .set({ state: "void" })
        .where(eq(payments.id, id));
    }
    return plan.insert.length;
  });
}

async function syncAccount(
  account: AccountRow,
  today: string,
  attended: Attended | null,
): Promise<{ added: number; waited: boolean }> {
  const ref = account.providerRef;
  if (!ref) return { added: 0, waited: false };
  const used = account.fetchDay === today ? account.fetches : 0;
  if (!attended && used >= UNATTENDED_A_DAY) return { added: 0, waited: true };
  if (!attended) {
    await db
      .update(accounts)
      .set({ fetchDay: today, fetches: used + 1 })
      .where(eq(accounts.id, account.id));
  }

  let from: string | null = null;
  if (account.syncedThrough) {
    // A hold can stay open for weeks; asking from its date lets it close.
    const [pending] = await db
      .select({ date: min(payments.date) })
      .from(payments)
      .where(
        and(eq(payments.accountId, account.id), eq(payments.state, "pending")),
      );
    const oldest = [account.syncedThrough, pending?.date ?? today].sort()[0];
    const start = addDays(oldest ?? today, -OVERLAP_DAYS);
    const limit = addDays(today, -LOOK_BACK_DAYS);
    from = start < limit ? limit : start;
  }

  const balance = await fetchBalance(ref, attended);
  const incoming = await fetchTransactions({ ref, from, attended });
  const added = await ingest({
    account,
    incoming,
    window: from ? { from, to: addDays(today, 60) } : null,
  });
  await db
    .update(accounts)
    .set({
      syncedThrough: today,
      backfilledAt: account.backfilledAt ?? new Date(),
      ...(balance
        ? {
            balanceMinor: balance.amountMinor,
            currency: balance.currency,
            balanceAt: new Date(),
          }
        : {}),
    })
    .where(eq(accounts.id, account.id));
  return { added, waited: false };
}

export interface SyncOutcome {
  status: "synced" | "busy" | "waiting" | "expired" | "failed";
  added: number;
}

export async function syncConnection(
  id: string,
  today: string,
  attended: Attended | null = null,
): Promise<SyncOutcome> {
  const [connection] = await db
    .update(connections)
    .set({ syncingSince: new Date() })
    .where(
      and(
        eq(connections.id, id),
        or(
          isNull(connections.syncingSince),
          lt(connections.syncingSince, fromNow(-CLAIM_MINUTES)),
        ),
      ),
    )
    .returning();
  if (!connection) return { status: "busy", added: 0 };

  const finish = (set: Partial<typeof connections.$inferInsert>) =>
    db
      .update(connections)
      .set({ syncingSince: null, ...set })
      .where(eq(connections.id, id));

  if (connection.accessUntil && connection.accessUntil < new Date()) {
    await finish({ status: "expired", nextSyncAt: fromNow(24 * 60) });
    return { status: "expired", added: 0 };
  }

  let added = 0;
  let waited = false;
  let broken: unknown = null;
  try {
    const mine = await db
      .select()
      .from(accounts)
      .where(and(eq(accounts.connectionId, id), eq(accounts.hidden, false)));
    for (const account of mine) {
      try {
        const result = await syncAccount(account, today, attended);
        added += result.added;
        waited ||= result.waited;
      } catch (error) {
        // One closed account must not hold back the ones after it.
        if (error instanceof BankError && error.accessEnded) throw error;
        broken ??= error;
      }
    }
    if (broken) throw broken;
    if (waited) {
      // Nothing was asked, so nothing is known: a failing bank stays failing.
      await finish({ nextSyncAt: fromNow(EVERY_HOURS * 60) });
      return { status: "waiting", added };
    }
    await finish({
      status: "active",
      failures: 0,
      lastError: null,
      nextSyncAt: fromNow(EVERY_HOURS * 60),
      syncedAt: new Date(),
    });
    return { status: "synced", added };
  } catch (error) {
    return { status: await failed(connection, error, finish), added };
  }
}

async function failed(
  connection: ConnectionRow,
  error: unknown,
  finish: (set: Partial<typeof connections.$inferInsert>) => Promise<unknown>,
): Promise<"expired" | "waiting" | "failed"> {
  const lastError = reason(error);
  if (error instanceof BankError && error.accessEnded) {
    await finish({
      status: "expired",
      lastError,
      nextSyncAt: fromNow(24 * 60),
    });
    return "expired";
  }
  if (error instanceof BankError && error.rateLimited) {
    await finish({ lastError, nextSyncAt: fromNow(6 * 60) });
    return "waiting";
  }
  console.error(`[bank] sync of ${connection.id} failed: ${lastError}`);
  const failures = connection.failures + 1;
  await finish({
    // One bad night is not worth telling anyone about.
    status: failures >= 3 ? "failing" : connection.status,
    failures,
    lastError,
    nextSyncAt: fromNow(Math.min(15 * 2 ** failures, 12 * 60)),
  });
  return "failed";
}

/** Connections whose turn it is, longest overdue first. */
export async function dueConnections() {
  return db
    .select({ id: connections.id, subject: connections.subject })
    .from(connections)
    .where(lte(connections.nextSyncAt, new Date()))
    .orderBy(connections.nextSyncAt)
    .limit(20);
}

export async function isSyncing(subject: string): Promise<boolean> {
  const row = await db.query.connections.findFirst({
    where: and(
      eq(connections.subject, subject),
      gt(connections.syncingSince, fromNow(-CLAIM_MINUTES)),
    ),
  });
  return row !== undefined;
}
