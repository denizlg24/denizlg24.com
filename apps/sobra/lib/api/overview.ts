import type { SobraOverview } from "@repo/schemas/sobra";
import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, connections, type MemberRow } from "@/db/schema";
import {
  budgetStatuses,
  monthBills,
  openBook,
  periodInfo,
  totals,
  upcoming,
} from "@/lib/book";
import { isBusy } from "@/lib/busy";
import { perDay, sumSpent } from "@/lib/money/budgets";
import { addDays, daysBetween } from "@/lib/money/dates";
import { periodLength, previousPeriod, within } from "@/lib/money/periods";
import { projection, spendingPlan } from "@/lib/money/plan";
import { bankState } from "./accounts";
import { toCheck } from "./payments";

const SHOWN_BILLS = 6;
const SHOWN_CHECKS = 3;

export async function overview(member: MemberRow): Promise<SobraOverview> {
  const [book, checks, banks, [held]] = await Promise.all([
    openBook(member),
    toCheck(member.subject),
    db
      .select()
      .from(connections)
      .where(eq(connections.subject, member.subject)),
    db
      .select({ value: count() })
      .from(accounts)
      .where(eq(accounts.subject, member.subject)),
  ]);
  const { period, today } = book;
  const statuses = budgetStatuses(book);
  const sums = totals(book, statuses);
  const budgeted = statuses.length > 0;
  const last = previousPeriod(book.month, period);
  const known = book.since !== null && book.since <= last.end;
  const elapsed = daysBetween(period.start, today);

  const incomeMinor = book.entries.reduce(
    (total, entry) =>
      entry.income && within(period, entry.date)
        ? total - entry.spentMinor
        : total,
    0,
  );
  const plan = spendingPlan(
    sums,
    budgeted,
    incomeMinor,
    book.expectedIncomeMinor,
    monthBills(book).length,
  );
  const projected = projection(
    today,
    period.end,
    sums.spentMinor,
    plan.everydayMinor,
    monthBills(book),
  );
  const daily = new Map<string, number>();
  for (const spend of book.spends) {
    daily.set(spend.date, (daily.get(spend.date) ?? 0) + spend.spentMinor);
  }
  const length = Math.max(periodLength(period), known ? periodLength(last) : 0);
  let running = 0;
  let lastRunning = 0;
  const line = Array.from({ length }, (_, index) => {
    const date = addDays(period.start, index);
    const lastDate = addDays(last.start, index);
    running += daily.get(date) ?? 0;
    lastRunning += daily.get(lastDate) ?? 0;
    return {
      date,
      projectedMinor: projected(date),
      spentMinor: date <= today && date <= period.end ? running : null,
      lastMinor: known && lastDate <= last.end ? lastRunning : null,
    };
  });

  const synced = banks
    .flatMap((bank) => (bank.syncedAt ? [bank.syncedAt] : []))
    .sort((left, right) => left.getTime() - right.getTime())[0];
  return {
    plan,
    period: periodInfo(book),
    currency: member.currency,
    leftMinor: budgeted ? sums.leftMinor : null,
    perDayMinor: budgeted
      ? perDay({
          leftMinor: sums.leftMinor,
          billsMinor: sums.billsMinor,
          today,
          end: period.end,
        })
      : null,
    availableMinor: budgeted ? sums.availableMinor : null,
    spentMinor: sums.spentMinor,
    lastSpentMinor: known
      ? sumSpent(book.spends, {
          start: last.start,
          end: [addDays(last.start, elapsed), last.end].sort()[0] ?? last.end,
        })
      : null,
    forecastMinor: sums.forecastMinor,
    billsMinor: sums.billsMinor,
    incomeMinor,
    line,
    toCheck: checks.payments.slice(0, SHOWN_CHECKS),
    toCheckCount: checks.count,
    upcoming: upcoming(book).slice(0, SHOWN_BILLS),
    budgets: statuses,
    otherSpentMinor: sums.otherSpentMinor,
    accounts: {
      count: held?.value ?? 0,
      syncedAt: synced?.toISOString() ?? null,
      needsRenewal: banks.filter((bank) =>
        ["expired", "expiring"].includes(bankState(bank)),
      ).length,
      syncing:
        isBusy(member.subject) ||
        banks.some((bank) => bank.syncingSince !== null),
    },
    unconverted: book.unconverted,
  };
}
