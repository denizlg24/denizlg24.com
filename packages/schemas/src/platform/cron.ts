/**
 * Five-field cron (minute hour day-of-month month day-of-week) with lists,
 * ranges, steps, `?` and the English month and weekday names, read the way
 * robfig/cron v3's `ParseStandard` reads them, which is what picron runs.
 * No seconds and no `@daily` macros.
 */

interface FieldSpec {
  name: string;
  min: number;
  max: number;
  names?: readonly string[];
  /** Number the first entry of `names` stands for. */
  nameBase?: number;
}

const MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;
const WEEKDAY_NAMES = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;

const FIELDS: readonly FieldSpec[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
  { name: "day of week", min: 0, max: 6, names: WEEKDAY_NAMES, nameBase: 0 },
];

export interface ParsedCron {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  /** 0 is Sunday. */
  daysOfWeek: number[];
  /**
   * robfig's star bit: some term is `*` or `?` with a step of at most 1 (a
   * step of 2 or more is not one). Either day field having it makes the two day fields combine
   * with AND instead of OR.
   */
  dayOfMonthWildcard: boolean;
  dayOfWeekWildcard: boolean;
}

export type CronParseResult =
  | { ok: true; cron: ParsedCron }
  | { ok: false; error: string };

function parseValue(token: string, spec: FieldSpec): number | null {
  if (/^\d+$/.test(token)) return Number(token);
  const index = spec.names?.indexOf(token.toLowerCase()) ?? -1;
  return index < 0 ? null : index + (spec.nameBase ?? 0);
}

interface Term {
  values: number[];
  star: boolean;
}

function expandTerm(term: string, spec: FieldSpec): Term | string {
  const [range = "", step, ...extra] = term.split("/");
  if (extra.length > 0) return `"${term}" is not valid`;
  let stepSize = 1;
  if (step !== undefined) {
    if (!/^\d+$/.test(step) || Number(step) < 1) {
      return `step "${step}" must be a positive integer`;
    }
    stepSize = Number(step);
  }
  const [start = "", end, ...rest] = range.split("-");
  const wildcard = start === "*" || start === "?";
  let from: number;
  let to: number;
  if (wildcard) {
    from = spec.min;
    to = spec.max;
  } else {
    const first = parseValue(start, spec);
    if (rest.length > 0 || first === null) return `"${term}" is not valid`;
    from = first;
    if (end === undefined) {
      to = step === undefined ? first : spec.max;
    } else {
      const last = parseValue(end, spec);
      if (last === null) return `"${term}" is not valid`;
      to = last;
    }
  }
  if (from < spec.min || to > spec.max || from > to) {
    return `${spec.name} must be within ${spec.min}-${spec.max}`;
  }
  const values: number[] = [];
  for (let value = from; value <= to; value += stepSize) values.push(value);
  return { values, star: wildcard && stepSize === 1 };
}

function expandField(
  field: string,
  spec: FieldSpec,
): { values: number[]; star: boolean } | string {
  const values = new Set<number>();
  let star = false;
  for (const term of field.split(",")) {
    if (term === "") continue;
    const expanded = expandTerm(term, spec);
    if (typeof expanded === "string") return expanded;
    star ||= expanded.star;
    for (const value of expanded.values) values.add(value);
  }
  return { values: [...values].sort((a, b) => a - b), star };
}

export function parseCron(expression: string): CronParseResult {
  if (/(?:^|\s)(?:CRON_)?TZ=/i.test(expression)) {
    return {
      ok: false,
      error: "CRON_TZ= and TZ= are not accepted; set timeZone instead",
    };
  }
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== FIELDS.length) {
    return {
      ok: false,
      error: `Expected 5 fields (minute hour day-of-month month day-of-week), got ${expression.trim() === "" ? 0 : fields.length}`,
    };
  }
  const expanded: { values: number[]; star: boolean }[] = [];
  for (const [index, spec] of FIELDS.entries()) {
    const field = expandField(fields[index] ?? "", spec);
    if (typeof field === "string") {
      return { ok: false, error: `${spec.name}: ${field}` };
    }
    expanded.push(field);
  }
  const [minutes, hours, daysOfMonth, months, weekdays] = expanded;
  if (!minutes || !hours || !daysOfMonth || !months || !weekdays) {
    return { ok: false, error: "Expected 5 fields" };
  }
  return {
    ok: true,
    cron: {
      minutes: minutes.values,
      hours: hours.values,
      daysOfMonth: daysOfMonth.values,
      months: months.values,
      daysOfWeek: weekdays.values,
      dayOfMonthWildcard: daysOfMonth.star,
      dayOfWeekWildcard: weekdays.star,
    },
  };
}

export function isValidCronExpression(expression: string): boolean {
  return parseCron(expression).ok;
}

const ZONE_SHAPE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/;

/** An IANA name the runtime knows; numeric offsets and abbreviations are refused. */
export function isValidTimeZone(timeZone: string): boolean {
  if (!ZONE_SHAPE.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function localParts(instantMs: number, timeZone: string): LocalParts {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatterFor(timeZone).formatToParts(instantMs)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 0,
    day: parts.day ?? 0,
    hour: (parts.hour ?? 0) % 24,
    minute: parts.minute ?? 0,
  };
}

function offsetMs(instantMs: number, timeZone: string): number {
  const local = localParts(instantMs, timeZone);
  const asUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
  );
  return asUtc - Math.floor(instantMs / 60_000) * 60_000;
}

/** Null for a wall-clock time the zone skips (the spring-forward gap). */
function zonedToInstant(local: LocalParts, timeZone: string): number | null {
  const naive = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
  );
  const first = naive - offsetMs(naive, timeZone);
  const instant = naive - offsetMs(first, timeZone);
  const check = localParts(instant, timeZone);
  return check.year === local.year &&
    check.month === local.month &&
    check.day === local.day &&
    check.hour === local.hour &&
    check.minute === local.minute
    ? instant
    : null;
}

function dayMatches(cron: ParsedCron, date: Date): boolean {
  if (!cron.months.includes(date.getUTCMonth() + 1)) return false;
  const monthDay = cron.daysOfMonth.includes(date.getUTCDate());
  const weekDay = cron.daysOfWeek.includes(date.getUTCDay());
  if (cron.dayOfMonthWildcard || cron.dayOfWeekWildcard) {
    return monthDay && weekDay;
  }
  return monthDay || weekDay;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function clock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function isoDay(day: Date): string {
  return day.toISOString().slice(0, 10);
}

/**
 * Fire times that land on a DST change within `horizonDays` of `from`: times
 * the zone skips (the spring-forward gap, where the run is lost) and times it
 * repeats (fall-back, which picron dedupes). Warnings, never errors: the
 * schedule is valid, it just does not do what a reader would assume that day.
 */
export function dstWarnings(
  expression: string,
  timeZone: string,
  from: Date,
  horizonDays = 366,
): string[] {
  const parsed = parseCron(expression);
  if (!parsed.ok || !isValidTimeZone(timeZone)) return [];
  const { cron } = parsed;
  const start = localParts(from.getTime(), timeZone);
  const base = Date.UTC(start.year, start.month - 1, start.day);
  const noonOffset = (index: number) =>
    offsetMs(base + index * DAY_MS + 12 * HOUR_MS, timeZone);

  const candidates = new Set<number>();
  for (let index = 0; index < horizonDays; index++) {
    if (noonOffset(index) !== noonOffset(index + 1)) {
      candidates.add(index);
      candidates.add(index + 1);
    }
  }

  const warnings: string[] = [];
  for (const index of [...candidates].sort((a, b) => a - b)) {
    const day = new Date(base + index * DAY_MS);
    if (!dayMatches(cron, day)) continue;
    const skipped: string[] = [];
    const repeated: string[] = [];
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const local = {
          year: day.getUTCFullYear(),
          month: day.getUTCMonth() + 1,
          day: day.getUTCDate(),
          hour,
          minute,
        };
        const instant = zonedToInstant(local, timeZone);
        if (instant === null) {
          skipped.push(clock(hour, minute));
        } else {
          const twice = [HOUR_MS, -HOUR_MS].some((shift) => {
            const other = localParts(instant + shift, timeZone);
            return (
              other.year === local.year &&
              other.month === local.month &&
              other.day === local.day &&
              other.hour === hour &&
              other.minute === minute
            );
          });
          if (twice) repeated.push(clock(hour, minute));
        }
      }
    }
    const span = (times: string[]) =>
      times.length === 1
        ? (times[0] ?? "")
        : `${times[0]}-${times[times.length - 1]} (${times.length} fire times)`;
    if (skipped.length > 0) {
      warnings.push(
        `${isoDay(day)}: ${span(skipped)} does not exist in ${timeZone} (DST gap); those runs are skipped`,
      );
    }
    if (repeated.length > 0) {
      warnings.push(
        `${isoDay(day)}: ${span(repeated)} happens twice in ${timeZone} (DST overlap); the duplicate run is dropped`,
      );
    }
  }
  return warnings;
}

const MAX_SCAN_DAYS = 366 * 8;

/**
 * The next `count` fire times strictly after `after`, in the zone's wall
 * clock. Empty for an expression that cannot fire (31 February) or is invalid.
 */
export function nextCronRuns(
  expression: string,
  timeZone: string,
  after: Date,
  count: number,
): Date[] {
  const parsed = parseCron(expression);
  if (!parsed.ok || !isValidTimeZone(timeZone) || count < 1) return [];
  const { cron } = parsed;
  const start = localParts(after.getTime(), timeZone);
  const runs: Date[] = [];
  for (
    let offset = 0;
    offset < MAX_SCAN_DAYS && runs.length < count;
    offset++
  ) {
    const day = new Date(
      Date.UTC(start.year, start.month - 1, start.day + offset),
    );
    if (!dayMatches(cron, day)) continue;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const instant = zonedToInstant(
          {
            year: day.getUTCFullYear(),
            month: day.getUTCMonth() + 1,
            day: day.getUTCDate(),
            hour,
            minute,
          },
          timeZone,
        );
        if (instant !== null && instant > after.getTime()) {
          runs.push(new Date(instant));
          if (runs.length === count) return runs;
        }
      }
    }
  }
  return runs;
}
