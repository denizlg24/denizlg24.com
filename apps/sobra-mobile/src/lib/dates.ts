import type { SobraPeriod } from "@repo/schemas/sobra";

/** Dates on the wire are days, not moments: they are read and shown in UTC. */
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const DAY_MS = 86_400_000;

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
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const monthName = (date: Date) => MONTHS[date.getUTCMonth()] ?? "";

export function addDays(date: string, days: number): string {
  return new Date(utc(date).getTime() + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((utc(to).getTime() - utc(from).getTime()) / DAY_MS);
}

export const dayNumber = (date: string) => utc(date).getUTCDate();

/** "14 Jan" */
export function shortDay(date: string): string {
  const day = utc(date);
  return `${day.getUTCDate()} ${monthName(day).slice(0, 3)}`;
}

/** "28 January", with the year when it is not `today`'s. */
export function longDay(date: string, today?: string): string {
  const day = utc(date);
  const year =
    today && today.slice(0, 4) !== date.slice(0, 4)
      ? ` ${day.getUTCFullYear()}`
      : "";
  return `${day.getUTCDate()} ${monthName(day)}${year}`;
}

/** "Today", "Yesterday" or "Saturday 26 December". */
export function dayHeading(date: string, today: string): string {
  const ago = daysBetween(date, today);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return `${WEEKDAYS[utc(date).getUTCDay()]} ${longDay(date, today)}`;
}

export const shortMonth = (date: string) => monthName(utc(date)).slice(0, 3);

/** The calendar month most of a budget month falls in. */
export function periodMonth({
  start,
  end,
}: {
  start: string;
  end: string;
}): string {
  return addDays(start, Math.floor(daysBetween(start, end) / 2));
}

export const periodName = (period: { start: string; end: string }) =>
  monthName(utc(periodMonth(period)));

export function lastPeriodName(period: SobraPeriod): string {
  const middle = utc(periodMonth(period));
  return MONTHS[(middle.getUTCMonth() + 11) % 12] ?? "";
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The phone's own calendar day. */
export function localDay(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A `Date` at noon that day on this phone, for a native date picker. */
export function pickerDate(date: string): Date {
  const [year = 2000, month = 1, day = 1] = date.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

/** "09:12" today, "26 Dec" before. */
export function moment(iso: string): string {
  const at = new Date(iso);
  const day = localDay(at);
  return day === localDay()
    ? `${pad(at.getHours())}:${pad(at.getMinutes())}`
    : shortDay(day);
}
