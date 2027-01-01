import type {
  SobraBudgetStatus,
  SobraPeriod,
  SobraUpcoming,
} from "@repo/schemas/sobra";
import { and, eq, gte, min, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  budgetCategories,
  budgets,
  categories,
  type MemberRow,
  payments,
  recurring,
} from "@/db/schema";
import { todaysConverter } from "@/lib/ledger/rates";
import { rulesOf, salaryDates } from "@/lib/ledger/reconcile";
import {
  type Bill,
  budgetResult,
  forecast,
  type Spend,
  sumSpent,
} from "@/lib/money/budgets";
import { addDays, addMonths, daysBetween, todayIn } from "@/lib/money/dates";
import {
  distinctPaydays,
  type MonthRule,
  type Period,
  periodLength,
  periodOf,
  recentPeriods,
} from "@/lib/money/periods";
import {
  graceDays,
  matchOccurrences,
  type Occurrence,
} from "@/lib/money/recurring";

const HISTORY_MONTHS = 25;
const SHOWN_MONTHS = 6;

export async function monthRule(member: MemberRow): Promise<MonthRule> {
  if (member.monthStart.kind === "day") {
    return { startDay: member.monthStart.day };
  }
  const [first, ...rest] = distinctPaydays(await salaryDates(member.subject));
  return first ? { paydays: [first, ...rest] } : { startDay: 1 };
}

/** A payment as every total sees it. */
export interface Entry extends Spend {
  id: string;
  /** Counted as money received rather than spent. */
  income: boolean;
  shop: string;
}

export interface OpenBill extends Bill {
  recurringId: string;
  name: string;
  /** In the bill's own currency; `amountMinor` is in the member's. */
  ownMinor: number;
  currency: string;
}

export interface Book {
  member: MemberRow;
  today: string;
  month: MonthRule;
  period: Period;
  entries: Entry[];
  spends: Entry[];
  /** Unpaid, from the late ones to a month ahead. */
  bills: OpenBill[];
  expectedIncomeMinor: number;
  occurrences: Occurrence[];
  budgets: {
    row: typeof budgets.$inferSelect;
    categories: { id: string; name: string }[];
  }[];
  since: string | null;
  unconverted: number;
}

/** Everything the totals are worked out from, read once. */
export async function openBook(
  member: MemberRow,
  daysAhead = 31,
): Promise<Book> {
  const { subject } = member;
  const today = todayIn(member.timezone);
  const month = await monthRule(member);
  const period = periodOf(month, today);

  const [rows, budgetRows, claimed, rules, ruleRows, first, convert] =
    await Promise.all([
      db
        .select({
          id: payments.id,
          accountId: payments.accountId,
          date: payments.date,
          amountMinor: payments.amountMinor,
          currency: payments.currency,
          baseMinor: payments.baseMinor,
          shop: payments.shop,
          shopKey: payments.shopKey,
          categoryId: payments.categoryId,
          kind: categories.kind,
          recurringId: payments.recurringId,
          transferId: payments.transferId,
          excluded: payments.excluded,
        })
        .from(payments)
        .innerJoin(accounts, eq(accounts.id, payments.accountId))
        .leftJoin(categories, eq(categories.id, payments.categoryId))
        .where(
          and(
            eq(payments.subject, subject),
            ne(payments.state, "void"),
            eq(accounts.hidden, false),
            gte(payments.date, addMonths(today, -HISTORY_MONTHS)),
          ),
        ),
      db
        .select()
        .from(budgets)
        .where(eq(budgets.subject, subject))
        .orderBy(budgets.createdAt, budgets.id),
      db
        .select({
          budgetId: budgetCategories.budgetId,
          id: categories.id,
          name: categories.name,
        })
        .from(budgetCategories)
        .innerJoin(categories, eq(categories.id, budgetCategories.categoryId))
        .where(eq(categories.subject, subject))
        .orderBy(categories.name),
      rulesOf(subject),
      db
        .select({ id: recurring.id, categoryId: recurring.categoryId })
        .from(recurring)
        .where(eq(recurring.subject, subject)),
      db
        .select({ date: min(payments.date) })
        .from(payments)
        .where(and(eq(payments.subject, subject), ne(payments.state, "void"))),
      todaysConverter(subject, today),
    ]);

  const counted = rows.filter((row) => !row.transferId && !row.excluded);
  const entries = counted.flatMap((row): Entry[] =>
    row.baseMinor === null
      ? []
      : [
          {
            id: row.id,
            date: row.date,
            spentMinor: -row.baseMinor,
            categoryId: row.categoryId,
            bill: row.recurringId !== null,
            // Money back from a shop is a refund, not income.
            income:
              row.kind === "income" || (row.baseMinor > 0 && row.kind === null),
            shop: row.shop,
          },
        ],
  );

  const categoryOf = new Map(ruleRows.map((row) => [row.id, row.categoryId]));
  const horizon =
    [period.end, addDays(today, daysAhead)].sort()[1] ?? period.end;
  const occurrences = matchOccurrences({
    rules,
    payments: counted,
    from: addMonths(today, -3),
    to: horizon,
  });
  const unpriced = new Set<string>();
  let expectedIncomeMinor = 0;
  const bills = occurrences.flatMap((slot): OpenBill[] => {
    if (slot.paid || (slot.rule.direction === "in" && slot.date > period.end))
      return [];
    if (slot.date < addDays(today, -graceDays(slot.rule.cadence))) return [];
    const { rule } = slot;
    const amountMinor = convert(
      rule.amountMinor,
      rule.currency,
      member.currency,
      today,
    );
    if (amountMinor === null) {
      unpriced.add(rule.id);
      return [];
    }
    if (rule.direction === "in") {
      expectedIncomeMinor += amountMinor;
      return [];
    }
    return [
      {
        recurringId: rule.id,
        name: rule.name,
        date: slot.date,
        ownMinor: rule.amountMinor,
        currency: rule.currency,
        amountMinor,
        categoryId: categoryOf.get(rule.id) ?? null,
      },
    ];
  });

  return {
    member,
    today,
    month,
    period,
    entries,
    spends: entries.filter((entry) => !entry.income),
    bills,
    expectedIncomeMinor,
    occurrences,
    budgets: budgetRows.map((row) => ({
      row,
      categories: claimed
        .filter((category) => category.budgetId === row.id)
        .map(({ id, name }) => ({ id, name })),
    })),
    since: first[0]?.date ?? null,
    unconverted: counted.length - entries.length + unpriced.size,
  };
}

export function periodInfo(book: Book): SobraPeriod {
  return {
    ...book.period,
    today: book.today,
    day: daysBetween(book.period.start, book.today) + 1,
    days: periodLength(book.period),
  };
}

/** Bills still to pay before the month ends. */
export function monthBills(book: Book): OpenBill[] {
  return book.bills.filter((bill) => bill.date <= book.period.end);
}

export function budgetStatuses(book: Book): SobraBudgetStatus[] {
  const months = recentPeriods(book.month, book.today, SHOWN_MONTHS);
  const bills = monthBills(book);
  return book.budgets.map(({ row, categories: mine }) => {
    const ids = new Set(mine.map((category) => category.id));
    const spends = book.spends.filter(
      (spend) => spend.categoryId !== null && ids.has(spend.categoryId),
    );
    const result = budgetResult({
      budget: { ...row, categoryIds: [...ids] },
      spends,
      bills,
      month: book.month,
      today: book.today,
      since: book.since,
    });
    return {
      id: row.id,
      name: row.name,
      limitMinor: row.limitMinor,
      rollover: row.rollover,
      categories: mine,
      ...result,
      afterBillsMinor: result.leftMinor - result.billsMinor,
      months: months.map((period) => ({
        ...period,
        spentMinor: sumSpent(spends, period),
      })),
    };
  });
}

export interface Totals {
  spentMinor: number;
  otherSpentMinor: number;
  billsMinor: number;
  forecastMinor: number;
  availableMinor: number;
  leftMinor: number;
}

/** The month as a whole; spending outside every budget still uses up the total. */
export function totals(
  book: Book,
  statuses: readonly SobraBudgetStatus[],
): Totals {
  const covered = new Set(
    book.budgets.flatMap((budget) => budget.categories.map(({ id }) => id)),
  );
  const loose = (row: { categoryId: string | null }) =>
    row.categoryId === null || !covered.has(row.categoryId);
  const others = book.spends.filter(loose);
  const bills = monthBills(book);
  const otherSpentMinor = sumSpent(others, book.period);
  const availableMinor = statuses.reduce(
    (total, budget) => total + budget.availableMinor,
    0,
  );
  const months = recentPeriods(book.month, book.today, 4).slice(0, -1);
  const usual =
    months.reduce((total, month) => total + sumSpent(others, month), 0) /
    months.length;
  const otherForecast = forecast({
    spends: others,
    bills: bills.filter(loose),
    month: book.month,
    period: book.period,
    today: book.today,
    since: book.since,
    oneOffMinor: Math.max(50_00, usual / 4),
  });
  const spentMinor = sumSpent(book.spends, book.period);
  return {
    spentMinor,
    otherSpentMinor,
    billsMinor: bills.reduce((total, bill) => total + bill.amountMinor, 0),
    forecastMinor:
      otherForecast +
      statuses.reduce((total, budget) => total + budget.forecastMinor, 0),
    availableMinor,
    leftMinor: availableMinor - spentMinor,
  };
}

export function upcoming(book: Book): SobraUpcoming[] {
  const budgetOf = (categoryId: string | null) =>
    book.budgets.find((budget) =>
      budget.categories.some((category) => category.id === categoryId),
    )?.row.name ?? null;
  return book.bills.map((bill) => ({
    recurringId: bill.recurringId,
    name: bill.name,
    date: bill.date,
    amountMinor: bill.amountMinor,
    budget: budgetOf(bill.categoryId),
    late: bill.date < book.today,
  }));
}
