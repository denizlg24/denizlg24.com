/**
 * The model speaks in the phone's wall-clock time ("2026-12-05T07:30"); these
 * turn that into instants and triggers without going through UTC by accident.
 */

const LOCAL_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const LOCAL_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A local `YYYY-MM-DDTHH:mm[:ss]` as an instant; null when malformed or not a real date. */
export function parseLocalDateTime(value: string): Date | null {
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  const date = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s ?? 0),
  );
  if (
    date.getFullYear() !== Number(y) ||
    date.getMonth() !== Number(mo) - 1 ||
    date.getDate() !== Number(d) ||
    date.getHours() !== Number(h) ||
    date.getMinutes() !== Number(mi)
  ) {
    return null;
  }
  return date;
}

/** `HH:mm` on a local `YYYY-MM-DD`, as an instant. */
export function localDayAt(day: string, time: string): Date | null {
  const match = LOCAL_DAY.exec(day);
  if (!match) return null;
  return parseLocalDateTime(`${day}T${time}`);
}

export function parseClock(
  time: string,
): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/** Sunday = 1 … Saturday = 7, the numbering iOS calendar triggers use. */
export function iosWeekday(date: Date): number {
  return date.getDay() + 1;
}
