import type { SobraRollover } from "@repo/schemas/sobra";

import { daysBetween } from "./dates";
import {
  type MonthRule,
  type Period,
  periodLength,
  periodOf,
  previousPeriod,
  within,
} from "./periods";

/** A payment that counts as spending, in the member's currency. */
export interface Spend {
  date: string;
  /** Positive is money out; a refund is negative. */
  spentMinor: number;
  categoryId: string | null;
  /** It settled a recurring bill, so it says nothing about daily habits. */
  bill: boolean;
}

export interface Bill {
  date: string;
  amountMinor: number;
  categoryId: string | null;
}

export interface Budget {
  id: string;
  limitMinor: number;
  rollover: SobraRollover;
  startDate: string;
  /** Carried into `startDate` from before it. */
  openingMinor?: number;
  categoryIds: readonly string[];
}

export interface BudgetResult {
  carryMinor: number;
  availableMinor: number;
  spentMinor: number;
  leftMinor: number;
  billsMinor: number;
  forecastMinor: number;
}

export function sumSpent(spends: readonly Spend[], period: Period): number {
  return spends.reduce(
    (total, spend) =>
      within(period, spend.date) ? total + spend.spentMinor : total,
    0,
  );
}

const MAX_CARRY_MONTHS = 24;

/**
 * What earlier months leave behind. Worked out from the payments every time,
 * never stored: a late or recategorised payment changes a past month too.
 */
export function carryOver(input: {
  budget: Pick<
    Budget,
    "limitMinor" | "rollover" | "startDate" | "openingMinor"
  >;
  spends: readonly Spend[];
  month: MonthRule;
  period: Period;
}): number {
  const { budget, spends, month } = input;
  if (budget.rollover === "none") return 0;
  const history: Period[] = [];
  let cursor = previousPeriod(month, input.period);
  while (cursor.end >= budget.startDate && history.length < MAX_CARRY_MONTHS) {
    history.unshift(cursor);
    cursor = previousPeriod(month, cursor);
  }
  return history.reduce((carry, period) => {
    const left = budget.limitMinor + carry - sumSpent(spends, period);
    return budget.rollover === "both" ? left : Math.max(0, left);
  }, budget.openingMinor ?? 0);
}

/** Days of the usual pace mixed in, so one early dinner is not a trend. */
const PRIOR_DAYS = 14;
const PRIOR_MONTHS = 3;

/**
 * Where a month ends up: spent, plus the bills still to come, plus the days
 * left at this month's pace steadied by the last three. One payment above
 * `oneOffMinor` counts as spent but is not expected again.
 */
export function forecast(input: {
  spends: readonly Spend[];
  bills: readonly Bill[];
  month: MonthRule;
  period: Period;
  today: string;
  oneOffMinor: number;
  /** The first day there are payments for, so an unseen month is not a frugal one. */
  since: string | null;
}): number {
  const { spends, period, today, month } = input;
  const daily = (span: Period) =>
    spends.reduce(
      (total, spend) =>
        within(span, spend.date) &&
        !spend.bill &&
        spend.spentMinor <= input.oneOffMinor
          ? total + spend.spentMinor
          : total,
      0,
    );
  const elapsed = daysBetween(period.start, today) + 1;
  const remaining = daysBetween(today, period.end);

  let priorSpent = 0;
  let priorDays = 0;
  let cursor = period;
  for (let index = 0; index < PRIOR_MONTHS; index += 1) {
    cursor = previousPeriod(month, cursor);
    if (!input.since || cursor.start < input.since) break;
    priorSpent += daily(cursor);
    priorDays += periodLength(cursor);
  }
  const weight = priorDays > 0 ? PRIOR_DAYS : 0;
  const usual = priorDays > 0 ? priorSpent / priorDays : 0;
  const pace = Math.max(
    0,
    (daily({ start: period.start, end: today }) + usual * weight) /
      (elapsed + weight),
  );
  const bills = input.bills.reduce(
    (total, bill) => total + bill.amountMinor,
    0,
  );
  return Math.round(sumSpent(spends, period) + bills + pace * remaining);
}

const ONE_OFF_SHARE = 0.25;

export function budgetResult(input: {
  budget: Budget;
  spends: readonly Spend[];
  /** Unpaid, due by the end of the month. */
  bills: readonly Bill[];
  month: MonthRule;
  today: string;
  since: string | null;
}): BudgetResult {
  const { budget, month, today, since } = input;
  const mine = new Set(budget.categoryIds);
  const claims = (row: { categoryId: string | null }) =>
    row.categoryId !== null && mine.has(row.categoryId);
  const spends = input.spends.filter(claims);
  const bills = input.bills.filter(claims);
  const period = periodOf(month, today);
  const carryMinor = carryOver({ budget, spends, month, period });
  const availableMinor = budget.limitMinor + carryMinor;
  const spentMinor = sumSpent(spends, period);
  return {
    carryMinor,
    availableMinor,
    spentMinor,
    leftMinor: availableMinor - spentMinor,
    billsMinor: bills.reduce((total, bill) => total + bill.amountMinor, 0),
    forecastMinor: forecast({
      spends,
      bills,
      month,
      period,
      today,
      since,
      oneOffMinor: budget.limitMinor * ONE_OFF_SHARE,
    }),
  };
}

/** Rounds up to a figure someone would choose: 5s below 100, then 10s, then 50s. */
export function roundLimit(minor: number): number {
  const step = minor < 100_00 ? 5_00 : minor < 1000_00 ? 10_00 : 50_00;
  return Math.max(step, Math.ceil(minor / step) * step);
}

/** What is left after the bills to come, over the days left, today included. */
export function perDay(input: {
  leftMinor: number;
  billsMinor: number;
  today: string;
  end: string;
}): number {
  const days = daysBetween(input.today, input.end) + 1;
  return Math.max(0, Math.floor((input.leftMinor - input.billsMinor) / days));
}
