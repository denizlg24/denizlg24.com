import { formatBytes } from "@repo/cloud-ui/format";
import {
  type AlertComparison,
  type AlertRule,
  type AlertRuleCreate,
  type AlertRuleUnit,
  COMPARISON_LABELS,
  type MetricCatalogEntry,
  type SafeNotificationEvent,
} from "@repo/schemas/cloud";
import { parseDuration, parseSize, sizeInput } from "./tasks";

/** `90061` -> `1d 1h`, `125` -> `2m 5s`, `0` -> `0s`. Negative keeps its sign. */
export function formatSeconds(value: number): string {
  const total = Math.floor(Math.abs(value));
  const sign = value < 0 ? "-" : "";
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${sign}${days}d${hours > 0 ? ` ${hours}h` : ""}`;
  if (hours > 0) return `${sign}${hours}h${minutes > 0 ? ` ${minutes}m` : ""}`;
  if (minutes > 0) {
    return `${sign}${minutes}m${seconds > 0 ? ` ${seconds}s` : ""}`;
  }
  return `${sign}${seconds}s`;
}

/** A sampled value in its unit, as the alert body renders it. */
export function formatMetricValue(value: number, unit: AlertRuleUnit): string {
  switch (unit) {
    case "percent":
      return `${value.toFixed(1)}%`;
    case "celsius":
      return `${value.toFixed(1)}°C`;
    case "ratio":
      return value.toFixed(2);
    case "bytes":
      return formatBytes(value);
    case "bytes_per_second":
      return `${formatBytes(value)}/s`;
    case "count":
      return Number.isInteger(value)
        ? value.toLocaleString("en-US")
        : value.toFixed(1);
    case "seconds":
      return formatSeconds(value);
    case "milliseconds":
      return `${value.toFixed(value < 10 ? 1 : 0)} ms`;
    case "megahertz":
      return value >= 1_000
        ? `${(value / 1_000).toFixed(2)} GHz`
        : `${value.toFixed(0)} MHz`;
    case "rpm":
      return `${value.toFixed(0)} rpm`;
    case "volts":
      return `${value.toFixed(3)} V`;
    case "watts":
      return `${value.toFixed(1)} W`;
    case "amps":
      return `${value.toFixed(2)} A`;
  }
}

/** `5m`, `90s`, `1h`, `300` (seconds) to whole seconds; null when unreadable. */
export function parseSeconds(text: string): number | null {
  const trimmed = text.trim().toLowerCase();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  if (/^\d+(?:\.\d+)?\s*d$/.test(trimmed)) {
    return Math.round(Number.parseFloat(trimmed) * 86_400);
  }
  if (/ms$/.test(trimmed)) return null;
  const ms = parseDuration(trimmed);
  return ms === null ? null : Math.round(ms / 1_000);
}

/** Whole seconds as the largest exact unit `parseSeconds` reads back: `5m`, `90s`, `1d`. */
export function secondsInput(seconds: number): string {
  if (seconds > 0 && seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds > 0 && seconds % 3_600 === 0) return `${seconds / 3_600}h`;
  if (seconds > 0 && seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/**
 * A threshold typed in its unit: sizes for bytes (`1MB`), durations for
 * seconds (`15m`), plain numbers otherwise (a trailing `%` is allowed).
 */
export function parseThreshold(
  text: string,
  unit: AlertRuleUnit,
): number | null {
  const trimmed = text.trim();
  if (unit === "bytes" || unit === "bytes_per_second") {
    return parseSize(trimmed.replace(/\/s$/i, ""));
  }
  if (unit === "seconds") return parseSeconds(trimmed);
  const plain = trimmed.replace(/\s*%$/, "");
  if (!/^-?\d+(?:\.\d+)?$/.test(plain)) return null;
  return Number(plain);
}

/** A threshold as editable text `parseThreshold` reads back. */
export function thresholdInput(value: number, unit: AlertRuleUnit): string {
  if ((unit === "bytes" || unit === "bytes_per_second") && value >= 0) {
    return Number.isInteger(value) ? sizeInput(value) : String(value);
  }
  if (unit === "seconds" && Number.isInteger(value) && value >= 0) {
    return secondsInput(value);
  }
  return String(value);
}

export const COMPARISON_WORDS: Record<AlertComparison, string> = {
  gt: "above",
  gte: "at or above",
  lt: "below",
  lte: "at or below",
};

/**
 * One line for a rule's condition: `avg 5m > 80.0%`, with ` for 15m` when the
 * breach must hold.
 */
export function conditionText(
  rule: Pick<
    AlertRule,
    | "aggregate"
    | "windowSeconds"
    | "comparison"
    | "threshold"
    | "unit"
    | "forSeconds"
  >,
): string {
  const base = `${rule.aggregate} ${formatSeconds(rule.windowSeconds)} ${COMPARISON_LABELS[rule.comparison]} ${formatMetricValue(rule.threshold, rule.unit)}`;
  return rule.forSeconds > 0
    ? `${base} for ${formatSeconds(rule.forSeconds)}`
    : base;
}

/** `host:swap.usage_percent` -> `host`. */
export function seriesSource(series: string): string {
  const index = series.indexOf(":");
  return index > 0 ? series.slice(0, index) : series;
}

/**
 * A rule's writable fields. The update schema is the create schema made
 * partial, and zod 4 fills every omitted field with its create default, so a
 * patch must carry all of these, not only the one that changed.
 */
export function ruleInput(rule: AlertRule): AlertRuleCreate {
  return {
    name: rule.name,
    description: rule.description,
    enabled: rule.enabled,
    series: rule.series,
    aggregate: rule.aggregate,
    windowSeconds: rule.windowSeconds,
    comparison: rule.comparison,
    threshold: rule.threshold,
    forSeconds: rule.forSeconds,
    severity: rule.severity,
    cooldownMinutes: rule.cooldownMinutes,
    unit: rule.unit,
  };
}

/**
 * When each rule last fired, from notification events keyed
 * `metric_rule:<rule id>` (resolutions are not firings). The latest
 * `lastSeenAt` wins when a rule appears more than once.
 */
export function lastFiredByRule(
  events: readonly Pick<
    SafeNotificationEvent,
    "type" | "eventKey" | "lastSeenAt"
  >[],
): Map<string, string> {
  const fired = new Map<string, string>();
  const prefix = "metric_rule:";
  for (const event of events) {
    if (event.type !== "metric_rule" || !event.eventKey.startsWith(prefix)) {
      continue;
    }
    const id = event.eventKey.slice(prefix.length);
    const current = fired.get(id);
    if (!current || Date.parse(event.lastSeenAt) > Date.parse(current)) {
      fired.set(id, event.lastSeenAt);
    }
  }
  return fired;
}

export const ALERT_SORTS = [
  "name",
  "metric",
  "state",
  "severity",
  "fired",
] as const;
export type AlertSort = (typeof ALERT_SORTS)[number];

const SEVERITY_RANK = { error: 0, warn: 1, info: 2 } as const;

export function alertSortValue(
  rule: AlertRule,
  key: AlertSort,
  lastFired: string | undefined,
): string | number | null {
  switch (key) {
    case "name":
      return rule.name.toLowerCase();
    case "metric":
      return rule.series;
    case "state":
      return `${rule.state === "firing" ? 0 : rule.enabled ? 1 : 2}${rule.name.toLowerCase()}`;
    case "severity":
      return `${SEVERITY_RANK[rule.severity]}${rule.name.toLowerCase()}`;
    case "fired":
      return lastFired ? Date.parse(lastFired) : null;
  }
}

/**
 * A threshold to start a new rule at: for a percentage, 80 or ten points
 * above the current value (at most 99); otherwise half again the current
 * value, rounded up (1 when it reads 0); 0 with no sample.
 */
export function suggestThreshold(
  entry: Pick<MetricCatalogEntry, "unit" | "lastValue"> | null,
): number {
  if (!entry) return 0;
  const last = entry.lastValue;
  if (entry.unit === "percent") {
    return last === null
      ? 80
      : Math.min(99, Math.max(80, Math.ceil(last + 10)));
  }
  if (last === null) return 0;
  if (last === 0) return 1;
  return Math.ceil(Math.abs(last) * 1.5);
}

/** A new rule over a catalog entry, at the create schema's defaults. */
export function suggestRule(entry: MetricCatalogEntry | null): AlertRuleCreate {
  return {
    name: entry ? `${entry.label} high` : "",
    description: null,
    enabled: true,
    series: entry?.name ?? "",
    aggregate: "avg",
    windowSeconds: 300,
    comparison: "gt",
    threshold: suggestThreshold(entry),
    forSeconds: 0,
    severity: "warn",
    cooldownMinutes: 60,
    unit: entry?.unit ?? "count",
  };
}
