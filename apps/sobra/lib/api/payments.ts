import { randomUUID } from "node:crypto";
import type {
  SobraPayment,
  SobraPaymentInput,
  SobraPaymentPatch,
  SobraPayments,
  SobraPaymentsQuery,
} from "@repo/schemas/sobra";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  isNull,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  budgetCategories,
  budgets,
  categories,
  type MemberRow,
  payments,
  shops,
} from "@/db/schema";
import { monthRule } from "@/lib/book";
import { addDays, addMonths, daysBetween, todayIn } from "@/lib/money/dates";
import { shopKey } from "@/lib/money/identity";
import { periodOf, previousPeriod, recentPeriods } from "@/lib/money/periods";
import { Refusal } from "@/lib/session";

const columns = {
  id: payments.id,
  date: payments.date,
  shop: payments.shop,
  shopKey: payments.shopKey,
  detail: payments.detail,
  amountMinor: payments.amountMinor,
  currency: payments.currency,
  baseMinor: payments.baseMinor,
  state: payments.state,
  origin: payments.origin,
  excluded: payments.excluded,
  transferId: payments.transferId,
  recurringId: payments.recurringId,
  note: payments.note,
  toCheck: payments.toCheck,
  accountId: accounts.id,
  accountName: accounts.name,
  categoryId: categories.id,
  categoryName: categories.name,
  budgetId: budgets.id,
  budgetName: budgets.name,
};

const joined = () =>
  db
    .select(columns)
    .from(payments)
    .innerJoin(accounts, eq(accounts.id, payments.accountId))
    .leftJoin(categories, eq(categories.id, payments.categoryId))
    .leftJoin(budgetCategories, eq(budgetCategories.categoryId, categories.id))
    .leftJoin(budgets, eq(budgets.id, budgetCategories.budgetId))
    .$dynamic();

type Joined = Awaited<ReturnType<typeof joined>>[number];

function present(row: Joined): SobraPayment {
  return {
    id: row.id,
    date: row.date,
    shop: row.shop,
    detail: row.detail,
    amountMinor: row.amountMinor,
    currency: row.currency,
    baseMinor: row.baseMinor,
    pending: row.state === "pending",
    manual: row.origin === "manual",
    excluded: row.excluded,
    transfer: row.transferId !== null,
    bill: row.recurringId !== null,
    note: row.note,
    account: { id: row.accountId, name: row.accountName },
    category:
      row.categoryId && row.categoryName
        ? { id: row.categoryId, name: row.categoryName }
        : null,
    budget:
      row.budgetId && row.budgetName
        ? { id: row.budgetId, name: row.budgetName }
        : null,
    toCheck: row.toCheck,
  };
}

const mine = (subject: string) =>
  and(
    eq(payments.subject, subject),
    ne(payments.state, "void"),
    eq(accounts.hidden, false),
  );

/** The same rule `openBook` applies: refunds are spending, income is not. */
const counts = and(isNull(payments.transferId), eq(payments.excluded, false));
const isSpending = and(
  sql`${categories.kind} is distinct from 'income'`,
  or(sql`${payments.amountMinor} < 0`, sql`${categories.id} is not null`),
);

async function span(member: MemberRow, query: SobraPaymentsQuery) {
  const today = todayIn(member.timezone);
  const month = await monthRule(member);
  const current = periodOf(month, today);
  switch (query.period) {
    case "this":
      return { ...current, today };
    case "last":
      return { ...previousPeriod(month, current), today };
    case "3m":
    case "6m": {
      const months = recentPeriods(month, today, query.period === "3m" ? 3 : 6);
      return {
        start: months[0]?.start ?? current.start,
        end: current.end,
        today,
      };
    }
    case "all": {
      const [first] = await db
        .select({ date: sql<string | null>`min(${payments.date})` })
        .from(payments)
        .where(eq(payments.subject, member.subject));
      return { start: first?.date ?? current.start, end: current.end, today };
    }
  }
}

const like = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** "12.50" and "12,5" find an amount; anything else is only text. */
function amountText(text: string): SQL | undefined {
  const match = text.replace(/[€$£\s]/g, "").match(/^(\d+)(?:[.,](\d{1,2}))?$/);
  if (!match) return undefined;
  const whole = Number(match[1]) * 100;
  if (!Number.isSafeInteger(whole)) return undefined;
  if (match[2] === undefined) {
    return sql`abs(${payments.amountMinor}) between ${whole} and ${whole + 99}`;
  }
  return sql`abs(${payments.amountMinor}) = ${whole + Number(match[2].padEnd(2, "0"))}`;
}

export async function searchPayments(
  member: MemberRow,
  query: SobraPaymentsQuery,
): Promise<SobraPayments> {
  const { today, ...period } = await span(member, query);
  const q = query.q;
  const filters = and(
    mine(member.subject),
    query.flow === "all"
      ? undefined
      : query.flow === "spending"
        ? and(counts, isSpending)
        : and(
            counts,
            sql`not (${isSpending})`,
            sql`${payments.amountMinor} > 0`,
          ),
    q
      ? or(
          ilike(payments.shop, like(q)),
          ilike(payments.detail, like(q)),
          ilike(payments.note, like(q)),
          ilike(categories.name, like(q)),
          ilike(budgets.name, like(q)),
          ilike(accounts.name, like(q)),
          amountText(q),
        )
      : undefined,
    query.budget === "none"
      ? isNull(budgets.id)
      : query.budget
        ? eq(budgets.id, query.budget)
        : undefined,
    query.category === "none"
      ? isNull(categories.id)
      : query.category
        ? eq(categories.id, query.category)
        : undefined,
    query.account ? eq(accounts.id, query.account) : undefined,
    query.min === undefined
      ? undefined
      : sql`abs(coalesce(${payments.baseMinor}, ${payments.amountMinor})) >= ${query.min}`,
    query.max === undefined
      ? undefined
      : sql`abs(coalesce(${payments.baseMinor}, ${payments.amountMinor})) <= ${query.max}`,
  );
  const inPeriod = and(
    gte(payments.date, period.start),
    lte(payments.date, period.end),
  );
  const picked = and(
    filters,
    inPeriod,
    query.from ? gte(payments.date, query.from) : undefined,
    query.to ? lte(payments.date, query.to) : undefined,
  );

  // Money in reads as a positive figure when it is what was asked for.
  const signed =
    query.flow === "in"
      ? sql`coalesce(sum(${payments.baseMinor}), 0)::float8`
      : sql`coalesce(-sum(${payments.baseMinor}), 0)::float8`;
  const direction = query.dir === "asc" ? asc : desc;
  const size = sql`coalesce(${payments.baseMinor}, ${payments.amountMinor})`;
  const order = {
    date: [direction(payments.date)],
    shop: [direction(sql`lower(${payments.shop})`), desc(payments.date)],
    // Largest first means most spent, so the stored sign is turned round.
    amount: [direction(sql`-(${size})`), desc(payments.date)],
  }[query.sort];

  const aggregate = db
    .select({
      count: sql<number>`count(*)::int`,
      total: sql<number>`${signed}`,
      unconverted: sql<number>`(count(*) filter (where ${payments.baseMinor} is null))::int`,
    })
    .from(payments)
    .innerJoin(accounts, eq(accounts.id, payments.accountId))
    .leftJoin(categories, eq(categories.id, payments.categoryId))
    .leftJoin(budgetCategories, eq(budgetCategories.categoryId, categories.id))
    .leftJoin(budgets, eq(budgets.id, budgetCategories.budgetId))
    .where(picked);
  const daily = db
    .select({
      date: payments.date,
      spent: sql<number>`${signed}`,
    })
    .from(payments)
    .innerJoin(accounts, eq(accounts.id, payments.accountId))
    .leftJoin(categories, eq(categories.id, payments.categoryId))
    .leftJoin(budgetCategories, eq(budgetCategories.categoryId, categories.id))
    .leftJoin(budgets, eq(budgets.id, budgetCategories.budgetId))
    .where(and(filters, inPeriod))
    .groupBy(payments.date);

  const [rows, [sums], byDay] = await Promise.all([
    joined()
      .where(picked)
      .orderBy(...order, payments.id)
      .limit(query.limit)
      .offset(query.offset),
    aggregate,
    daily,
  ]);
  const spent = new Map(byDay.map((day) => [day.date, day.spent]));
  const last = period.end < today ? period.end : today;
  const length = Math.max(0, daysBetween(period.start, last) + 1);
  const counted = (sums?.count ?? 0) - (sums?.unconverted ?? 0);
  return {
    period,
    payments: rows.map(present),
    count: sums?.count ?? 0,
    totalMinor: sums?.total ?? 0,
    averageMinor: counted > 0 ? Math.round((sums?.total ?? 0) / counted) : 0,
    days: Array.from({ length }, (_, index) => {
      const date = addDays(period.start, index);
      return { date, spentMinor: spent.get(date) ?? 0 };
    }),
    unconverted: sums?.unconverted ?? 0,
  };
}

/** The latest payment to each shop nobody could place. */
export async function toCheck(
  subject: string,
): Promise<{ payments: SobraPayment[]; count: number }> {
  const rows = await joined()
    .where(and(mine(subject), counts, eq(payments.toCheck, true)))
    .orderBy(desc(payments.date), payments.id);
  const seen = new Set<string>();
  const first = rows.filter((row) => {
    if (seen.has(row.shopKey)) return false;
    seen.add(row.shopKey);
    return true;
  });
  return { payments: first.slice(0, 20).map(present), count: first.length };
}

export async function findPayment(
  subject: string,
  id: string,
): Promise<SobraPayment> {
  const [row] = await joined().where(
    and(eq(payments.subject, subject), eq(payments.id, id)),
  );
  if (!row) throw new Refusal(404, "not_found");
  return present(row);
}

export async function ownCategory(subject: string, id: string) {
  const row = await db.query.categories.findFirst({
    where: and(eq(categories.id, id), eq(categories.subject, subject)),
  });
  if (!row) throw new Refusal(400, "unknown_category");
  return row;
}

export async function ownAccount(subject: string, id: string) {
  const row = await db.query.accounts.findFirst({
    where: and(eq(accounts.id, id), eq(accounts.subject, subject)),
  });
  if (!row) throw new Refusal(400, "unknown_account");
  return row;
}

/** Cash and anything else no bank reports lives in an account of its own. */
async function cashAccount(member: MemberRow): Promise<string> {
  const held = await db.query.accounts.findFirst({
    where: and(
      eq(accounts.subject, member.subject),
      isNull(accounts.identity),
      eq(accounts.currency, member.currency),
    ),
    orderBy: accounts.createdAt,
  });
  if (held) return held.id;
  const [made] = await db
    .insert(accounts)
    .values({
      subject: member.subject,
      name: "Cash",
      currency: member.currency,
    })
    .returning({ id: accounts.id });
  if (!made) throw new Error("account_missing");
  return made.id;
}

export async function addPayment(
  member: MemberRow,
  input: SobraPaymentInput,
): Promise<SobraPayment> {
  const today = todayIn(member.timezone);
  if (input.date > addDays(today, 1) || input.date < addMonths(today, -24)) {
    throw new Refusal(400, "date_out_of_range");
  }
  if (input.accountId) await ownAccount(member.subject, input.accountId);
  if (input.categoryId) await ownCategory(member.subject, input.categoryId);
  const currency = input.currency ?? member.currency;
  const [row] = await db
    .insert(payments)
    .values({
      subject: member.subject,
      accountId: input.accountId ?? (await cashAccount(member)),
      origin: "manual",
      state: "booked",
      date: input.date,
      amountMinor: input.amountMinor,
      currency,
      baseMinor: currency === member.currency ? input.amountMinor : null,
      shop: input.shop,
      shopKey: shopKey(input.shop),
      detail: input.shop,
      contentKey: `manual:${randomUUID()}`,
      categoryId: input.categoryId ?? null,
      categorySource: input.categoryId ? "user" : null,
      note: input.note ?? null,
    })
    .returning({ id: payments.id });
  if (!row) throw new Error("payment_missing");
  return findPayment(member.subject, row.id);
}

export async function editPayment(
  subject: string,
  id: string,
  patch: SobraPaymentPatch,
): Promise<SobraPayment> {
  const row = await db.query.payments.findFirst({
    where: and(eq(payments.id, id), eq(payments.subject, subject)),
  });
  if (!row) throw new Refusal(404, "not_found");
  const { categoryId } = patch;
  if (categoryId) await ownCategory(subject, categoryId);

  await db.transaction(async (tx) => {
    await tx
      .update(payments)
      .set({
        ...(categoryId !== undefined
          ? {
              categoryId,
              categorySource: "user" as const,
              toCheck: false,
              // Placing it by hand says it was not a move between accounts.
              ...(categoryId ? { transferId: null } : {}),
            }
          : {}),
        ...(patch.excluded !== undefined
          ? { excluded: patch.excluded, toCheck: false }
          : {}),
        ...(patch.shop ? { shop: patch.shop, renamed: true } : {}),
        ...(patch.note !== undefined ? { note: patch.note || null } : {}),
      })
      .where(eq(payments.id, id));
    if (categoryId && row.transferId) {
      await tx
        .update(payments)
        .set({ transferId: null })
        .where(
          and(
            eq(payments.subject, subject),
            eq(payments.transferId, row.transferId),
          ),
        );
    }
    if (categoryId && patch.always) {
      const name = patch.shop ?? row.shop;
      await tx
        .insert(shops)
        .values({
          subject,
          key: row.shopKey,
          name,
          categoryId,
          source: "user",
        })
        .onConflictDoUpdate({
          target: [shops.subject, shops.key],
          set: {
            categoryId,
            source: "user",
            unsure: false,
            confidence: null,
            updatedAt: new Date(),
          },
        });
      await tx
        .update(payments)
        .set({ categoryId, categorySource: "shop", toCheck: false })
        .where(
          and(
            eq(payments.subject, subject),
            eq(payments.shopKey, row.shopKey),
            sql`${payments.categorySource} is distinct from 'user'`,
            isNull(payments.transferId),
          ),
        );
    }
  });
  return findPayment(subject, id);
}

/** Only what was typed in: a bank's payment would be back on the next sync. */
export async function removePayment(subject: string, id: string) {
  const gone = await db
    .delete(payments)
    .where(
      and(
        eq(payments.id, id),
        eq(payments.subject, subject),
        eq(payments.origin, "manual"),
      ),
    )
    .returning({ id: payments.id });
  if (gone.length === 0) throw new Refusal(404, "not_found");
}
