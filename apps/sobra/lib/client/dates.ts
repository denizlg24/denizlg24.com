import { addDays, addMonths, daysBetween } from "@/lib/money/dates";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function parts(date: string) {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return { year, month: MONTHS[month - 1] ?? "", day };
}

/** "18 Jan" */
export function shortDate(date: string): string {
  const { day, month } = parts(date);
  return `${day} ${month.slice(0, 3)}`;
}

/** "18 January" */
export function longDate(date: string): string {
  const { day, month } = parts(date);
  return `${day} ${month}`;
}

/** "18 January", with the year when it is not `today`'s. */
export function dayAndYear(date: string, today: string): string {
  return date.slice(0, 4) === today.slice(0, 4)
    ? longDate(date)
    : `${longDate(date)} ${date.slice(0, 4)}`;
}

/** "18 Jan", with the year when it is not `today`'s. */
export function shortAndYear(date: string, today: string): string {
  return date.slice(0, 4) === today.slice(0, 4)
    ? shortDate(date)
    : `${shortDate(date)} ${date.slice(0, 4)}`;
}

/**
 * A budget month goes by the calendar month it is mostly in: 28 December to
 * 27 January is January.
 */
export function monthName(period: { start: string; end: string }): string {
  const middle = addDays(
    period.start,
    Math.floor(daysBetween(period.start, period.end) / 2),
  );
  return parts(middle).month;
}

export function monthBefore(period: { start: string; end: string }): string {
  return monthName({
    start: addMonths(period.start, -1),
    end: addDays(period.start, -1),
  });
}

const two = (value: number) => String(value).padStart(2, "0");

const localDate = (at: Date) =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;

/** Browser time zone, so never while rendering on the server. */
export function localToday(): string {
  return localDate(new Date());
}

/** "09:12" today, "27 Dec" before. Browser only, like `localToday`. */
export function when(instant: string): string {
  const at = new Date(instant);
  const date = localDate(at);
  return date === localToday()
    ? `${two(at.getHours())}:${two(at.getMinutes())}`
    : shortDate(date);
}

export function instantDate(instant: string): string {
  return localDate(new Date(instant));
}
