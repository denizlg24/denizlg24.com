/** US equity session arithmetic in New York time. Holidays are not modelled. */

const format = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const OPEN = 9 * 60 + 30;
const CLOSE = 16 * 60;
/** Index and ETF options trade to 16:15, and closing prints settle after the bell. */
const SETTLED = CLOSE + 15;

function newYork(at: Date) {
  const parts = new Map(
    format.formatToParts(at).map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`,
    weekend: ["Sat", "Sun"].includes(parts.get("weekday") ?? ""),
    minutes: Number(parts.get("hour")) * 60 + Number(parts.get("minute")),
  };
}

export const newYorkDate = (at: Date) => newYork(at).date;

export function inSession(at = new Date()) {
  const { weekend, minutes } = newYork(at);
  return !weekend && minutes >= OPEN && minutes < SETTLED;
}

function previousWeekday(date: string) {
  const day = new Date(`${date}T12:00:00Z`);
  do day.setUTCDate(day.getUTCDate() - 1);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
  return day.toISOString().slice(0, 10);
}

/** The session whose prices are current: today once it has opened. */
export function currentSession(at = new Date()) {
  const { date, weekend, minutes } = newYork(at);
  return !weekend && minutes >= OPEN ? date : previousWeekday(date);
}

/** The most recent session that has finished. */
export function lastClosedSession(at = new Date()) {
  const { date, weekend, minutes } = newYork(at);
  return !weekend && minutes >= SETTLED ? date : previousWeekday(date);
}

/** Whether something fetched at `fetchedAt` already holds the last session's close. */
export function coversLastClose(fetchedAt: number, at = new Date()) {
  const fetched = new Date(fetchedAt);
  return (
    !inSession(fetched) && lastClosedSession(fetched) >= lastClosedSession(at)
  );
}
