/** Session arithmetic in a market's own time. Holidays are not modelled. */

function sessionClock(timeZone: string, open: number, settled: number) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const local = (at: Date) => {
    const parts = new Map(
      format.formatToParts(at).map((part) => [part.type, part.value]),
    );
    return {
      date: `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`,
      weekend: ["Sat", "Sun"].includes(parts.get("weekday") ?? ""),
      minutes: Number(parts.get("hour")) * 60 + Number(parts.get("minute")),
    };
  };
  const inSession = (at = new Date()) => {
    const { weekend, minutes } = local(at);
    return !weekend && minutes >= open && minutes < settled;
  };
  /** The most recent session that has finished. */
  const lastClosedSession = (at = new Date()) => {
    const { date, weekend, minutes } = local(at);
    return !weekend && minutes >= settled ? date : previousWeekday(date);
  };
  return {
    date: (at: Date) => local(at).date,
    inSession,
    lastClosedSession,
    /** The session whose prices are current: today once it has opened. */
    currentSession: (at = new Date()) => {
      const { date, weekend, minutes } = local(at);
      return !weekend && minutes >= open ? date : previousWeekday(date);
    },
    /** Whether something fetched at `fetchedAt` already holds the last session's close. */
    coversLastClose: (fetchedAt: number, at = new Date()) => {
      const fetched = new Date(fetchedAt);
      return (
        !inSession(fetched) &&
        lastClosedSession(fetched) >= lastClosedSession(at)
      );
    },
  };
}
export type SessionClock = ReturnType<typeof sessionClock>;

function previousWeekday(date: string) {
  const day = new Date(`${date}T12:00:00Z`);
  do day.setUTCDate(day.getUTCDate() - 1);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
  return day.toISOString().slice(0, 10);
}

const at = (hour: number, minute: number) => hour * 60 + minute;

/** Index and ETF options trade to 16:15, and closing prints settle after the bell. */
export const newYorkClock = sessionClock(
  "America/New_York",
  at(9, 30),
  at(16, 15),
);
/** All of Europe opens and closes together; the end leaves room for the auction and Yahoo's delay. */
export const europeClock = sessionClock("Europe/London", at(8, 0), at(16, 55));

export const {
  date: newYorkDate,
  inSession,
  currentSession,
  lastClosedSession,
  coversLastClose,
} = newYorkClock;
