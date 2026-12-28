import type { SobraPayments } from "@repo/schemas/sobra";
import { addDays, dayNumber, longDay, shortDay, shortMonth } from "@/lib/dates";
import type { Span } from "./filters";

export interface Bucket extends Span {
  spentMinor: number;
  /** Under the bar. */
  mark: string;
  name: string;
}

type Days = SobraPayments["days"];

const DAILY = 45;
const WEEKLY = 130;

function sum(days: Days): number {
  return days.reduce((total, day) => total + day.spentMinor, 0);
}

/** One bar a day while they fit, then a week, then a month. */
export function bucketsOf(all: Days, span: Span | null): Bucket[] {
  const days = span
    ? all.filter(({ date }) => date >= span.from && date <= span.to)
    : all;
  if (days.length <= DAILY) {
    return days.map(({ date, spentMinor }) => ({
      from: date,
      to: date,
      spentMinor,
      mark: String(dayNumber(date)),
      name: longDay(date),
    }));
  }
  if (days.length <= WEEKLY) {
    return Array.from({ length: Math.ceil(days.length / 7) }, (_, index) => {
      const week = days.slice(index * 7, index * 7 + 7);
      const from = week[0]?.date ?? "";
      const to = week.at(-1)?.date ?? from;
      return {
        from,
        to,
        spentMinor: sum(week),
        mark: shortDay(from),
        name: `${shortDay(from)} to ${shortDay(to)}`,
      };
    });
  }
  const months = new Map<string, Days>();
  for (const day of days) {
    const month = day.date.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), day]);
  }
  return [...months].map(([month, held]) => {
    const first = `${month}-01`;
    return {
      from: held[0]?.date ?? first,
      to: held.at(-1)?.date ?? addDays(first, 27),
      spentMinor: sum(held),
      mark: shortMonth(first),
      name: `${shortMonth(first)} ${month.slice(0, 4)}`,
    };
  });
}
