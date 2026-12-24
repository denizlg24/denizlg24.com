const DAY = 24 * 60 * 60_000;

export function sportsTimeZone(): string {
  return process.env.APP_TIMEZONE || "Europe/Lisbon";
}

/** The calendar day a moment falls on at home, as `YYYY-MM-DD`. */
export function dayKey(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** `count` consecutive days, starting with the one `now` falls on. */
export function dayKeys(
  now: number,
  count: number,
  timeZone: string,
): string[] {
  const first = Date.parse(`${dayKey(now, timeZone)}T12:00:00Z`);
  return Array.from({ length: count }, (_, index) =>
    new Date(first + index * DAY).toISOString().slice(0, 10),
  );
}

/** "Today", "Tomorrow", then "Sat 26 Dec". */
export function dayLabel(day: string, today: string): string {
  const at = Date.parse(`${day}T12:00:00Z`);
  const ahead = Math.round((at - Date.parse(`${today}T12:00:00Z`)) / DAY);
  if (ahead === 0) return "Today";
  if (ahead === 1) return "Tomorrow";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(at)
    .replace(",", "");
}

export function timeLabel(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}
