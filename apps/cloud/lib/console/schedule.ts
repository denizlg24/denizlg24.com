import { type ParsedCron, parseCron } from "@repo/schemas/platform";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
const LIST_MAX = 4;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** The step of an arithmetic run starting at `start`, or null. */
function stepOf(values: readonly number[], start: number): number | null {
  if (values.length < 2 || values[0] !== start) return null;
  const step = (values[1] ?? 0) - (values[0] ?? 0);
  return values.every((value, index) => value === start + index * step)
    ? step
    : null;
}

/** `[1,2,3,5]` -> `1–3, 5` with names when given. */
function ranges(values: readonly number[], name: (value: number) => string) {
  const parts: string[] = [];
  let index = 0;
  while (index < values.length) {
    const first = values[index] ?? 0;
    let last = first;
    while (values[index + 1] === last + 1) {
      index += 1;
      last = values[index] ?? last;
    }
    parts.push(
      last - first >= 2
        ? `${name(first)}–${name(last)}`
        : last === first
          ? name(first)
          : `${name(first)}, ${name(last)}`,
    );
    index += 1;
  }
  return parts.join(", ");
}

function clockPart(cron: ParsedCron): { text: string; daily: boolean } {
  const { minutes, hours } = cron;
  const allMinutes = minutes.length === 60;
  const allHours = hours.length === 24;
  if (allMinutes && allHours) return { text: "Every minute", daily: false };
  if (allHours) {
    const step = stepOf(minutes, 0);
    if (step !== null && 60 % step === 0) {
      return { text: `Every ${step} minutes`, daily: false };
    }
    if (minutes.length <= LIST_MAX) {
      return {
        text: `Hourly at ${minutes.map((minute) => `:${pad(minute)}`).join(", ")}`,
        daily: false,
      };
    }
    return { text: `${minutes.length} times an hour`, daily: false };
  }
  if (minutes.length === 1) {
    const minute = minutes[0] ?? 0;
    const step = stepOf(hours, hours[0] ?? 0);
    if (step !== null && step > 1 && hours.length > LIST_MAX) {
      return {
        text: `Every ${step} hours at :${pad(minute)}`,
        daily: false,
      };
    }
    if (hours.length <= LIST_MAX) {
      return {
        text: hours.map((hour) => `${pad(hour)}:${pad(minute)}`).join(", "),
        daily: true,
      };
    }
    return {
      text: `:${pad(minute)} past ${ranges(hours, pad)}`,
      daily: false,
    };
  }
  if (minutes.length * hours.length <= LIST_MAX) {
    return {
      text: hours
        .flatMap((hour) =>
          minutes.map((minute) => `${pad(hour)}:${pad(minute)}`),
        )
        .join(", "),
      daily: true,
    };
  }
  return {
    text: `${minutes.length} times an hour, ${ranges(hours, pad)}h`,
    daily: false,
  };
}

function dayPart(cron: ParsedCron): string | null {
  const weekdays =
    cron.dayOfWeekWildcard || cron.daysOfWeek.length === 7
      ? null
      : ranges(cron.daysOfWeek, (day) => WEEKDAYS[day] ?? String(day));
  const monthDays =
    cron.dayOfMonthWildcard || cron.daysOfMonth.length === 31
      ? null
      : `day ${ranges(cron.daysOfMonth, String)}`;
  if (weekdays && monthDays) return `${monthDays} or ${weekdays}`;
  return weekdays ?? monthDays;
}

/**
 * A cron expression as one short line: `Daily at 03:00`, `Every 15 minutes`,
 * `09:00 on Mon–Fri`, `Hourly at :05, day 1`. Null for an invalid expression.
 */
export function describeCron(expression: string): string | null {
  const parsed = parseCron(expression);
  if (!parsed.ok) return null;
  const { cron } = parsed;
  const clock = clockPart(cron);
  const days = dayPart(cron);
  const months =
    cron.months.length === 12
      ? null
      : ranges(cron.months, (month) => MONTHS[month - 1] ?? String(month));
  let text = clock.daily && !days ? `Daily at ${clock.text}` : clock.text;
  if (days) text += clock.daily ? ` on ${days}` : `, ${days}`;
  if (months) text += ` in ${months}`;
  return text;
}

export type RunTone = "good" | "critical" | "warning" | "muted";

/** Picron's outcome words to a status tone; anything unknown reads muted. */
export function runTone(status: string): RunTone {
  switch (status) {
    case "success":
      return "good";
    case "failed":
    case "resolve_failed":
    case "error":
    case "timeout":
      return "critical";
    case "running":
      return "warning";
    default:
      return "muted";
  }
}

export const RUN_TONE_TEXT: Record<RunTone, string> = {
  good: "text-status-good",
  critical: "text-status-critical",
  warning: "text-status-warning",
  muted: "text-muted-foreground",
};

export const RUN_TONE_FILL: Record<RunTone, string> = {
  good: "bg-status-good",
  critical: "bg-status-critical",
  warning: "bg-status-warning",
  muted: "bg-muted-foreground/40",
};

/** `resolve_failed` -> `resolve failed`. */
export function outcomeLabel(status: string): string {
  return status.replaceAll("_", " ");
}

/** A fire time in the job's zone: `Thu 11 Dec 03:00`. */
export function formatFire(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .format(at)
      .replace(",", "");
  } catch {
    return at.toISOString();
  }
}

/** Every IANA zone the runtime knows, the job's default first. */
export function timeZones(first: string): string[] {
  const all = Intl.supportedValuesOf("timeZone");
  return [first, ...all.filter((zone) => zone !== first)];
}
