import { randomUUID } from "node:crypto";
import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";

import { db } from "@/db";
import {
  accounts,
  budgetCategories,
  categories,
  payments,
  recurring,
  shops,
} from "@/db/schema";
import { addDays, addMonths } from "@/lib/money/dates";
import {
  findRecurring,
  graceDays,
  matchOccurrences,
  type PaymentLike,
  type Rule,
  usualAmount,
} from "@/lib/money/recurring";
import { findTransfers } from "@/lib/money/transfers";

const HISTORY_MONTHS = 14;
export const historyStart = (today: string) =>
  addMonths(today, -HISTORY_MONTHS);

/** Whether a rule, even a dismissed one, already speaks for this payment. */
export const spokenFor = (
  rules: readonly { shopKey: string | null; direction: "out" | "in" }[],
  payment: Pick<PaymentLike, "shopKey" | "amountMinor">,
) =>
  rules.some(
    (rule) =>
      rule.shopKey === payment.shopKey &&
      rule.direction === (payment.amountMinor < 0 ? "out" : "in"),
  );

/** Moves between the member's own accounts, which are neither spent nor earned. */
export async function linkTransfers(subject: string, today: string) {
  const rows = await db
    .select({
      id: payments.id,
      accountId: payments.accountId,
      date: payments.date,
      amountMinor: payments.amountMinor,
      currency: payments.currency,
    })
    .from(payments)
    .innerJoin(accounts, eq(accounts.id, payments.accountId))
    .where(
      and(
        eq(payments.subject, subject),
        eq(payments.state, "booked"),
        eq(payments.origin, "bank"),
        isNull(payments.transferId),
        // A person's own verdict on a payment outranks a matching amount.
        sql`${payments.categorySource} is distinct from 'user'`,
        eq(payments.excluded, false),
        eq(accounts.hidden, false),
        gte(payments.date, historyStart(today)),
      ),
    );
  const pairs = findTransfers(rows);
  for (const { outId, inId } of pairs) {
    await db
      .update(payments)
      .set({
        transferId: randomUUID(),
        toCheck: false,
        categoryId: null,
        categorySource: null,
        recurringId: null,
      })
      .where(inArray(payments.id, [outId, inId]));
  }
  if (pairs.length > 0) await forgetPlaces(subject);
}

/**
 * The other half of a transfer can arrive days late, with the bank it came
 * from. What was made of the first half until then goes.
 */
async function forgetPlaces(subject: string) {
  const usedShops = db
    .select({ key: payments.shopKey })
    .from(payments)
    .where(and(eq(payments.subject, subject), isNull(payments.transferId)));
  await db
    .delete(shops)
    .where(
      and(
        eq(shops.subject, subject),
        ne(shops.source, "user"),
        notInArray(shops.key, usedShops),
      ),
    );
  await db
    .delete(categories)
    .where(
      and(
        eq(categories.subject, subject),
        eq(categories.origin, "ai"),
        sql`not exists (select 1 from ${payments} where ${payments.categoryId} = ${categories.id})`,
        sql`not exists (select 1 from ${shops} where ${shops.categoryId} = ${categories.id})`,
        sql`not exists (select 1 from ${budgetCategories} where ${budgetCategories.categoryId} = ${categories.id})`,
      ),
    );
}

export async function rulesOf(subject: string): Promise<Rule[]> {
  return db
    .select({
      id: recurring.id,
      accountId: recurring.accountId,
      name: recurring.name,
      direction: recurring.direction,
      amountMinor: recurring.amountMinor,
      currency: recurring.currency,
      cadence: recurring.cadence,
      anchorDate: recurring.anchorDate,
      endDate: recurring.endDate,
      shopKey: recurring.shopKey,
    })
    .from(recurring)
    .where(and(eq(recurring.subject, subject), eq(recurring.status, "active")));
}

export async function steadyPayments(subject: string, since: string) {
  return db
    .select({
      id: payments.id,
      accountId: payments.accountId,
      date: payments.date,
      amountMinor: payments.amountMinor,
      currency: payments.currency,
      shopKey: payments.shopKey,
      shop: payments.shop,
      detail: payments.detail,
      recurringId: payments.recurringId,
      categoryId: payments.categoryId,
    })
    .from(payments)
    .innerJoin(accounts, eq(accounts.id, payments.accountId))
    .where(
      and(
        eq(payments.subject, subject),
        ne(payments.state, "void"),
        isNull(payments.transferId),
        eq(payments.excluded, false),
        eq(accounts.hidden, false),
        gte(payments.date, since),
      ),
    );
}

/** Spots new bills, then ties every payment to the bill it settled. */
export async function reconcileRecurring(subject: string, today: string) {
  const since = historyStart(today);
  const rows = await steadyPayments(subject, since);
  const held = await db
    .select()
    .from(recurring)
    .where(eq(recurring.subject, subject));
  const payees = new Set(rows.map((row) => row.shopKey));
  const baseless = held.filter(
    (rule) =>
      rule.found &&
      rule.status !== "dismissed" &&
      rule.shopKey !== null &&
      !payees.has(rule.shopKey),
  );
  if (baseless.length > 0) {
    await db.delete(recurring).where(
      inArray(
        recurring.id,
        baseless.map((rule) => rule.id),
      ),
    );
  }
  const known = held.filter((rule) => !baseless.includes(rule));

  const found = findRecurring(
    rows.filter((row) => !row.recurringId && !spokenFor(known, row)),
    today,
  );
  const hasSalary = known.some((rule) => rule.salary);
  const salary = hasSalary
    ? undefined
    : found
        .filter((rule) => rule.direction === "in" && rule.cadence === "monthly")
        .toSorted((left, right) => right.amountMinor - left.amountMinor)[0];
  if (found.length > 0) {
    await db.insert(recurring).values(
      found.map((rule) => ({
        subject,
        name: rule.name,
        direction: rule.direction,
        amountMinor: rule.amountMinor,
        currency: rule.currency,
        cadence: rule.cadence,
        anchorDate: rule.anchorDate,
        accountId: rule.accountId,
        shopKey: rule.shopKey,
        status: rule.sure ? ("active" as const) : ("suggested" as const),
        found: true,
        salary: rule === salary,
      })),
    );
  }

  const matched = matchOccurrences({
    rules: await rulesOf(subject),
    payments: rows,
    from: since,
    to: addDays(today, graceDays("yearly")),
  });
  const settledBy = new Map(
    matched.flatMap((slot) =>
      slot.paid ? [[slot.paid.id, slot.rule.id] as const] : [],
    ),
  );
  const loose = rows
    .filter((row) => row.recurringId && !settledBy.has(row.id))
    .map((row) => row.id);
  if (loose.length > 0) {
    await db
      .update(payments)
      .set({ recurringId: null })
      .where(inArray(payments.id, loose));
  }
  for (const row of rows) {
    const ruleId = settledBy.get(row.id);
    if (ruleId && row.recurringId !== ruleId) {
      await db
        .update(payments)
        .set({ recurringId: ruleId })
        .where(eq(payments.id, row.id));
    }
  }

  // The rule keeps the usual price, payee and category of what settled it.
  const settled = Map.groupBy(
    matched.flatMap(({ rule, paid }) =>
      paid ? [{ ruleId: rule.id, paid }] : [],
    ),
    ({ ruleId }) => ruleId,
  );
  for (const [ruleId, slots] of settled) {
    const paid = slots.at(-1)?.paid;
    if (!paid) continue;
    const row = rows.find((candidate) => candidate.id === paid.id);
    const rule = known.find((candidate) => candidate.id === ruleId);
    const pricedOn = rule?.pricedOn ?? null;
    const counted = slots
      .filter((slot) => pricedOn === null || slot.paid.date > pricedOn)
      .map((slot) => Math.abs(slot.paid.amountMinor));
    await db
      .update(recurring)
      .set({
        shopKey: rule?.shopKey ?? paid.shopKey,
        amountMinor:
          rule && counted.length === 0
            ? rule.amountMinor
            : usualAmount(counted),
        categoryId: rule?.categoryId ?? row?.categoryId ?? null,
      })
      .where(eq(recurring.id, ruleId));
  }
}

/** The days the salary landed, oldest first. */
export async function salaryDates(subject: string): Promise<string[]> {
  const rows = await db
    .select({ date: payments.date })
    .from(payments)
    .innerJoin(recurring, eq(recurring.id, payments.recurringId))
    .where(
      and(
        eq(payments.subject, subject),
        eq(recurring.salary, true),
        eq(recurring.direction, "in"),
        isNotNull(payments.recurringId),
        ne(payments.state, "void"),
      ),
    )
    .orderBy(payments.date);
  return rows.map((row) => row.date);
}
