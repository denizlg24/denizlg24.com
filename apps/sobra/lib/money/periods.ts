import { addDays, addMonths, daysBetween } from "./dates";

export interface Period {
  start: string;
  /** Inclusive. */
  end: string;
}

/** Either a fixed start day, or the days the salary landed, oldest first. */
export type MonthRule =
  | { startDay: number }
  | { paydays: readonly [string, ...string[]] };

/** Two salary payments closer than this are one payday: a bonus, a correction. */
const PAYDAY_MIN_GAP = 10;
const HALF_MONTH = 15;

export function distinctPaydays(dates: readonly string[]): string[] {
  const paydays: string[] = [];
  for (const date of [...dates].sort()) {
    const previous = paydays.at(-1);
    if (previous && daysBetween(previous, date) < PAYDAY_MIN_GAP) continue;
    paydays.push(date);
  }
  return paydays;
}

function fixedMonth(startDay: number, date: string): Period {
  const thisMonth = `${date.slice(0, 7)}-${String(startDay).padStart(2, "0")}`;
  const start = thisMonth <= date ? thisMonth : addMonths(thisMonth, -1);
  return { start, end: addDays(addMonths(start, 1), -1) };
}

/** Past the known paydays, the cycle repeats monthly from the nearest one. */
function payMonth(
  paydays: readonly [string, ...string[]],
  date: string,
): Period {
  const first = paydays[0];
  if (date < first) {
    let back = 1;
    while (addMonths(first, -back) > date) back += 1;
    return {
      start: addMonths(first, -back),
      end: addDays(addMonths(first, 1 - back), -1),
    };
  }
  const index = paydays.findLastIndex((payday) => payday <= date);
  const start = paydays[index] ?? first;
  const next = paydays[index + 1];
  let ahead = 1;
  // A payday nobody recognised still ends a month, or two would share a limit.
  const ends = (count: number) => {
    const monthly = addMonths(start, count);
    return next && daysBetween(monthly, next) < HALF_MONTH ? next : monthly;
  };
  while (ends(ahead) <= date) ahead += 1;
  return {
    start: ahead === 1 ? start : ends(ahead - 1),
    end: addDays(ends(ahead), -1),
  };
}

/** The budget month a date falls in. */
export function periodOf(rule: MonthRule, date: string): Period {
  return "startDay" in rule
    ? fixedMonth(rule.startDay, date)
    : payMonth(rule.paydays, date);
}

export function previousPeriod(rule: MonthRule, period: Period): Period {
  return periodOf(rule, addDays(period.start, -1));
}

/** `count` periods ending with the one that holds `date`, oldest first. */
export function recentPeriods(
  rule: MonthRule,
  date: string,
  count: number,
): Period[] {
  const periods = [periodOf(rule, date)];
  for (let left = count - 1; left > 0; left -= 1) {
    const earliest = periods[0];
    if (earliest) periods.unshift(previousPeriod(rule, earliest));
  }
  return periods;
}

export function periodLength(period: Period): number {
  return daysBetween(period.start, period.end) + 1;
}

export function within(period: Period, date: string): boolean {
  return date >= period.start && date <= period.end;
}
