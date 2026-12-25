export interface Day {
  date: string;
  count: number;
}

export interface Channel {
  /** Monday first. */
  weekday: string;
  /** One level per week, 0..1; null where the range has no such day. */
  levels: (number | null)[];
  days: (Day | null)[];
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_MS = 86_400_000;

/** Splits a run of days into seven channels, as a logic analyser would show them. */
export function toChannels(days: readonly Day[]): Channel[] {
  const [first] = days;
  if (!first) return [];
  const start = Date.parse(`${first.date}T00:00:00Z`);
  const lead = (new Date(start).getUTCDay() + 6) % 7;
  const slots = new Map(
    days.map((day) => [
      lead + Math.round((Date.parse(`${day.date}T00:00:00Z`) - start) / DAY_MS),
      day,
    ]),
  );
  const weeks = Math.floor(Math.max(...slots.keys()) / 7) + 1;
  const counts = days.map((day) => day.count).sort((a, b) => a - b);
  // One release day would flatten the rest of the year, so the busiest 5% clip.
  const peak = Math.max(1, counts[Math.floor(counts.length * 0.95)] ?? 1);
  return WEEKDAYS.map((weekday, row) => {
    const own = Array.from(
      { length: weeks },
      (_, week) => slots.get(week * 7 + row) ?? null,
    );
    return {
      weekday,
      days: own,
      // The square root keeps quiet days visible beside a release day.
      levels: own.map((day) => day && Math.min(1, Math.sqrt(day.count / peak))),
    };
  });
}

/** A square wave: each level holds for one unit of width. */
export function squareWave(
  levels: readonly (number | null)[],
  height: number,
): string {
  let path = "";
  let down = false;
  levels.forEach((level, index) => {
    if (level === null) {
      down = false;
      return;
    }
    const y = Number((height * (1 - level)).toFixed(2));
    path += `${down ? "L" : "M"}${index} ${y}H${index + 1}`;
    down = true;
  });
  return path;
}
