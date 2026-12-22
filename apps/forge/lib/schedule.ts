import { type ParsedCron, parseCron } from "@repo/schemas/platform";
import { isValidCron } from "./cron";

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
    const wrapsEvenly =
      (hours[0] ?? 0) + 24 - (hours[hours.length - 1] ?? 0) === step;
    if (step !== null && step > 1 && hours.length > LIST_MAX && wrapsEvenly) {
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
  const orRule = !cron.dayOfMonthWildcard && !cron.dayOfWeekWildcard;
  if (
    orRule &&
    (cron.daysOfMonth.length === 31 || cron.daysOfWeek.length === 7)
  ) {
    return null;
  }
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
  if (!isValidCron(expression)) return null;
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

/** A fire time in UTC, where the control plane's scheduler runs: `Thu 11 Dec 03:00`. */
const FIRE_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Built from parts: ICU's date-time joiner differs between engines (", " or " at "). */
export function formatFireUtc(at: Date): string {
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    FIRE_PARTS.formatToParts(at).find((entry) => entry.type === type)?.value ??
    "";
  return `${part("weekday")} ${part("day")} ${part("month")} ${part("hour")}:${part("minute")}`;
}

export const CRON_PRESETS = [
  { cron: "*/15 * * * *", label: "Every 15 min" },
  { cron: "0 * * * *", label: "Hourly" },
  { cron: "0 */6 * * *", label: "Every 6 h" },
  { cron: "0 3 * * *", label: "Nightly 03:00" },
  { cron: "0 4 * * 0", label: "Sundays 04:00" },
] as const;

/**
 * How a task is scheduled, in words: the cron read out (`Daily at 03:00`), the
 * raw expression when it reads as nothing simpler, `Once` for a one-off and
 * `Manual` for neither.
 */
export function scheduleText(task: {
  cronExpression: string | null;
  scheduledAt: string | null;
}): string {
  if (task.cronExpression) {
    return describeCron(task.cronExpression) ?? task.cronExpression;
  }
  return task.scheduledAt ? "Once" : "Manual";
}

/**
 * Time until something, coarse: `now` under a second, then `45s`, `31m`,
 * `14h 44m` under two days (the minutes dropped when zero) and `3d 4h` past.
 * Negative input reads as `now`.
 */
export function formatIn(ms: number): string {
  const seconds = Math.floor(ms / 1_000);
  if (seconds < 1) return "now";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest === 0 ? `${days}d` : `${days}d ${rest}h`;
}
