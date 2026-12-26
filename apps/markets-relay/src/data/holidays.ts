const iso = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day, 12));
const text = (day: Date) => day.toISOString().slice(0, 10);

/** The nth weekday of a month, or its last with `nth` 0. Monday is 1. */
function weekday(year: number, month: number, day: number, nth: number) {
  const at = nth ? iso(year, month, 1) : iso(year, month + 1, 0);
  const step = nth ? 1 : -1;
  while (at.getUTCDay() !== day) at.setUTCDate(at.getUTCDate() + step);
  if (nth) at.setUTCDate(at.getUTCDate() + (nth - 1) * 7);
  return text(at);
}

/** A fixed date moves to Friday from a Saturday and to Monday from a Sunday. */
function observed(year: number, month: number, day: number) {
  const at = iso(year, month, day);
  const shift = at.getUTCDay() === 6 ? -1 : at.getUTCDay() === 0 ? 1 : 0;
  at.setUTCDate(at.getUTCDate() + shift);
  return text(at);
}

/** Two days before Easter Sunday (the anonymous Gregorian algorithm). */
function goodFriday(year: number) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor((b + 8) / 25);
  const e = Math.floor((b - d + 1) / 3);
  const f = (19 * a + b - Math.floor(b / 4) - e + 15) % 30;
  const g = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - f - (c % 4)) % 7;
  const h = Math.floor((a + 11 * f + 22 * g) / 451);
  const days = f + g - 7 * h + 114;
  const at = iso(year, Math.floor(days / 31), (days % 31) + 1);
  at.setUTCDate(at.getUTCDate() - 2);
  return text(at);
}

/**
 * Whether US exchanges are shut all day by the standing holiday rules. One-off
 * closures, such as days of mourning, are not known.
 */
export function isMarketHoliday(date: string) {
  const year = Number(date.slice(0, 4));
  const newYear = iso(year, 1, 1);
  return [
    // A New Year's Day on a Saturday is not moved into the old year.
    newYear.getUTCDay() === 6 ? "" : observed(year, 1, 1),
    weekday(year, 1, 1, 3),
    weekday(year, 2, 1, 3),
    goodFriday(year),
    weekday(year, 5, 1, 0),
    observed(year, 6, 19),
    observed(year, 7, 4),
    weekday(year, 9, 1, 1),
    weekday(year, 11, 4, 4),
    observed(year, 12, 25),
  ].includes(date);
}
