import "server-only";

import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";

import { db } from "@/db";
import { creditAccounts, creditEntries, creditHolds } from "@/db/schema";
import {
  type CreditDetails,
  type CreditJob,
  type CreditKind,
  PER_CREDIT,
} from "./types";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const HOLD_MS = 15 * 60_000;

/** Every change to an account happens behind this lock. */
async function lock(
  tx: Transaction,
  person: string,
): Promise<{ balance: number; free: number }> {
  await tx
    .insert(creditAccounts)
    .values({ personId: person })
    .onConflictDoNothing();
  const [account] = await tx
    .select({ balance: creditAccounts.balance })
    .from(creditAccounts)
    .where(eq(creditAccounts.personId, person))
    .for("update");
  if (!account) throw new Error("The credit account is missing");
  // Left behind by a process that stopped before its answer was finished.
  await tx
    .delete(creditHolds)
    .where(
      and(
        eq(creditHolds.personId, person),
        lte(creditHolds.expiresAt, new Date()),
      ),
    );
  const [held] = await tx
    .select({ sum: sql<string>`coalesce(sum(${creditHolds.amount}), 0)` })
    .from(creditHolds)
    .where(eq(creditHolds.personId, person));
  return {
    balance: account.balance,
    free: account.balance - Number(held?.sum ?? 0),
  };
}

const addToBalance = (tx: Transaction, person: string, amount: number) =>
  tx
    .update(creditAccounts)
    .set({ balance: sql`${creditAccounts.balance} + ${amount}` })
    .where(eq(creditAccounts.personId, person));

/** In credits. Below zero after a refund of credits already used. */
export async function balanceOf(person: string): Promise<number> {
  const [account] = await db
    .select({ balance: creditAccounts.balance })
    .from(creditAccounts)
    .where(eq(creditAccounts.personId, person));
  return (account?.balance ?? 0) / PER_CREDIT;
}

/**
 * Sets aside up to `most`, and nothing at all when less than `least` is left.
 * Returns what was set aside.
 */
export async function hold(
  person: string,
  least: number,
  most: number,
): Promise<{ id: string; amount: number } | null> {
  // Nobody without a balance needs an account opened to be told so.
  if ((await balanceOf(person)) <= 0) return null;
  return db.transaction(async (tx) => {
    const { free } = await lock(tx, person);
    if (free <= 0 || free < least) return null;
    const amount = Math.min(free, most);
    const [row] = await tx
      .insert(creditHolds)
      .values({
        personId: person,
        amount,
        expiresAt: new Date(Date.now() + HOLD_MS),
      })
      .returning({ id: creditHolds.id });
    return row ? { id: row.id, amount } : null;
  });
}

export async function release(holdId: string): Promise<void> {
  await db.delete(creditHolds).where(eq(creditHolds.id, holdId));
}

/** Ends a hold with what the answer came to, added to the day's row. */
export async function spend(
  person: string,
  holdId: string,
  use: { job: CreditJob; amount: number; cost: number },
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  await db.transaction(async (tx) => {
    await lock(tx, person);
    await tx.delete(creditHolds).where(eq(creditHolds.id, holdId));
    await tx
      .insert(creditEntries)
      .values({
        personId: person,
        kind: use.job,
        amount: -use.amount,
        ref: `use:${person}:${use.job}:${day}`,
        details: { cost: use.cost, answers: 1 },
      })
      .onConflictDoUpdate({
        target: creditEntries.ref,
        set: {
          amount: sql`${creditEntries.amount} - ${use.amount}`,
          details: sql`jsonb_build_object(
            'cost', (${creditEntries.details}->>'cost')::numeric + ${use.cost}::numeric,
            'answers', (${creditEntries.details}->>'answers')::int + 1)`,
        },
      });
    await addToBalance(tx, person, -use.amount);
  });
}

interface Payment {
  person: string;
  order: string;
  ref: string;
  details: CreditDetails;
}

/** False when this reference was booked before. */
async function book(
  tx: Transaction,
  kind: CreditKind,
  { person, order, ref, details }: Payment,
  amount: number,
): Promise<boolean> {
  const added = await tx
    .insert(creditEntries)
    .values({ personId: person, kind, amount, ref, orderId: order, details })
    .onConflictDoNothing()
    .returning({ id: creditEntries.id });
  if (!added.length) return false;
  await addToBalance(tx, person, amount);
  return true;
}

export async function grant(
  payment: Payment,
  amount: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lock(tx, payment.person);
    return book(tx, "purchase", payment, amount);
  });
}

/**
 * Brings what an order has had taken back to `target` in all. Reading the
 * total behind the lock keeps two deliveries from each taking the same share.
 * Only `restore` lets it go down again, when a disputed payment is won.
 */
export async function takeBack(
  payment: Payment,
  target: number,
  restore = false,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lock(tx, payment.person);
    const [row] = await tx
      .select({ sum: sql<string>`coalesce(-sum(${creditEntries.amount}), 0)` })
      .from(creditEntries)
      .where(
        and(
          eq(creditEntries.personId, payment.person),
          eq(creditEntries.orderId, payment.order),
          eq(creditEntries.kind, "refund"),
        ),
      );
    const owed = target - Number(row?.sum ?? 0);
    if (owed === 0 || (owed < 0 && !restore)) return false;
    return book(tx, "refund", payment, -owed);
  });
}

export async function isBooked(person: string, ref: string): Promise<boolean> {
  const [row] = await db
    .select({ id: creditEntries.id })
    .from(creditEntries)
    .where(and(eq(creditEntries.personId, person), eq(creditEntries.ref, ref)));
  return row !== undefined;
}

export interface CreditEntry {
  id: string;
  kind: CreditKind;
  credits: number;
  details: CreditDetails;
  at: string;
}

export async function listEntries(
  person: string,
  kinds: CreditKind[],
  most: number,
): Promise<CreditEntry[]> {
  const rows = await db
    .select()
    .from(creditEntries)
    .where(
      and(
        eq(creditEntries.personId, person),
        inArray(creditEntries.kind, kinds),
      ),
    )
    .orderBy(desc(creditEntries.createdAt))
    .limit(most);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    credits: row.amount / PER_CREDIT,
    details: row.details,
    at: row.createdAt.toISOString(),
  }));
}

export async function customerOf(person: string): Promise<string | null> {
  const [row] = await db
    .select({ customer: creditAccounts.customerId })
    .from(creditAccounts)
    .where(eq(creditAccounts.personId, person));
  return row?.customer ?? null;
}

/** The first of two made at once is kept, and both callers are told of it. */
export async function keepCustomer(
  person: string,
  customer: string,
): Promise<string> {
  await db
    .insert(creditAccounts)
    .values({ personId: person, customerId: customer })
    .onConflictDoUpdate({
      target: creditAccounts.personId,
      set: {
        customerId: sql`coalesce(${creditAccounts.customerId}, ${customer})`,
      },
    });
  return (await customerOf(person)) ?? customer;
}

export async function forgetCustomer(customer: string): Promise<void> {
  await db
    .update(creditAccounts)
    .set({ customerId: null })
    .where(eq(creditAccounts.customerId, customer));
}
