import {
  OBSERVABILITY_MAX_POINTS,
  type ObservabilityAlert,
  type ObservabilityLogStream,
  type ObservabilityMatcher,
  type ObservabilitySilence,
} from "@repo/schemas/cloud";

export const GRAFANA_URL = "https://grafana.denizlg24.com";

export const METRIC_RANGES = [
  { value: "15m", seconds: 900 },
  { value: "1h", seconds: 3_600 },
  { value: "6h", seconds: 21_600 },
  { value: "24h", seconds: 86_400 },
  { value: "3d", seconds: 259_200 },
  { value: "7d", seconds: 604_800 },
] as const;
export type MetricRange = (typeof METRIC_RANGES)[number]["value"];
export const DEFAULT_METRIC_RANGE: MetricRange = "1h";

/** A known range name, or the default for anything else. */
export function metricRange(raw: string): MetricRange {
  return (
    METRIC_RANGES.find((range) => range.value === raw)?.value ??
    DEFAULT_METRIC_RANGE
  );
}

export function rangeSeconds(range: MetricRange): number {
  return METRIC_RANGES.find((entry) => entry.value === range)?.seconds ?? 3_600;
}

const NICE_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 10_800,
  21_600, 43_200, 86_400,
];

/**
 * Seconds between points for a range: the smallest round step that gives at
 * most `points` points, and never fewer seconds than the API's
 * range/OBSERVABILITY_MAX_POINTS floor.
 */
export function stepFor(seconds: number, points = 240): number {
  const floor = seconds / OBSERVABILITY_MAX_POINTS;
  const wanted = Math.max(floor, seconds / Math.max(1, points));
  const nice = NICE_STEPS.find((step) => step >= wanted);
  return nice ?? Math.ceil(wanted);
}

/** `15s`, `5m`, `1h`, `1d`, or plain seconds when it is not a round unit. */
export function formatStep(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

export type ValueUnit =
  | "percent"
  | "bytes"
  | "bytesRate"
  | "seconds"
  | "rate"
  | "none";

/**
 * What a query's values most likely measure, read off the expression: a
 * percent recording rule or a leading `100 *` is a percentage, a quantile over
 * `_seconds_bucket` a duration, a rate of a bytes counter bytes per second, any
 * other rate per second, a bytes metric bytes, a seconds gauge a duration.
 */
export function inferUnit(query: string): ValueUnit {
  const text = query.toLowerCase();
  if (/:percent\b|_percent\b|^\s*100\s*\*/.test(text)) return "percent";
  if (/histogram_quantile\s*\(/.test(text) && /_seconds_bucket\b/.test(text)) {
    return "seconds";
  }
  if (/\b(rate|irate|deriv)\s*\(/.test(text)) {
    return /_bytes_total\b/.test(text) ? "bytesRate" : "rate";
  }
  if (/_bytes\b|_bytes:|:[a-z_]*bytes\b/.test(text)) return "bytes";
  if (/_seconds\b/.test(text) && !/\btime\s*\(\)/.test(text)) return "seconds";
  return "none";
}

function trimNumber(value: number, digits: number): string {
  return Number(value.toFixed(digits)).toString();
}

const BYTE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

/** A value as the chart axis and legend print it: short, unit-aware. */
export function formatValue(value: number, unit: ValueUnit = "none"): string {
  if (!Number.isFinite(value)) return Number.isNaN(value) ? "NaN" : "∞";
  const magnitude = Math.abs(value);
  switch (unit) {
    case "percent":
      return `${trimNumber(value, magnitude < 10 ? 2 : 1)}%`;
    case "bytes": {
      let scaled = value;
      let index = 0;
      while (Math.abs(scaled) >= 1024 && index < BYTE_UNITS.length - 1) {
        scaled /= 1024;
        index += 1;
      }
      return `${trimNumber(scaled, Math.abs(scaled) < 10 ? 2 : 1)} ${BYTE_UNITS[index]}`;
    }
    case "seconds":
      if (magnitude === 0) return "0 s";
      if (magnitude < 1e-3) return `${trimNumber(value * 1e6, 0)} µs`;
      if (magnitude < 1) return `${trimNumber(value * 1e3, 1)} ms`;
      if (magnitude < 120) return `${trimNumber(value, 2)} s`;
      if (magnitude < 7_200) return `${trimNumber(value / 60, 1)} min`;
      if (magnitude < 172_800) return `${trimNumber(value / 3_600, 1)} h`;
      return `${trimNumber(value / 86_400, 1)} d`;
    case "rate":
      return `${formatValue(value)}/s`;
    case "bytesRate":
      return `${formatValue(value, "bytes")}/s`;
    case "none": {
      if (magnitude === 0) return "0";
      if (magnitude >= 1e12) return `${trimNumber(value / 1e12, 2)}T`;
      if (magnitude >= 1e9) return `${trimNumber(value / 1e9, 2)}G`;
      if (magnitude >= 1e6) return `${trimNumber(value / 1e6, 2)}M`;
      if (magnitude >= 1e4) return `${trimNumber(value / 1e3, 1)}k`;
      if (magnitude >= 100) return trimNumber(value, 0);
      if (magnitude >= 1) return trimNumber(value, 2);
      if (magnitude >= 1e-3) return trimNumber(value, 4);
      return value.toExponential(1);
    }
  }
}

export type LabelSet = Readonly<Record<string, string>>;

/**
 * The label names whose values differ between the sets, `__name__` first,
 * then alphabetical. A name missing from some sets counts as differing.
 */
export function differingLabels(sets: readonly LabelSet[]): string[] {
  if (sets.length < 2) return [];
  const names = new Set<string>();
  for (const set of sets) for (const name of Object.keys(set)) names.add(name);
  const differing = [...names].filter((name) => {
    const first = sets[0]?.[name];
    return sets.some((set) => set[name] !== first);
  });
  return differing.sort((a, b) =>
    a === "__name__" ? -1 : b === "__name__" ? 1 : a.localeCompare(b),
  );
}

/**
 * A compact name for one series: only the labels in `keys`, as
 * `name{a="1", b="2"}` when `__name__` differs, `{a="1"}` otherwise. With no
 * differing keys the full set prints; an empty set prints `{}`.
 */
export function seriesName(set: LabelSet, keys: readonly string[]): string {
  const shown = keys.length > 0 ? keys : Object.keys(set).sort();
  const metric = shown.includes("__name__") ? (set.__name__ ?? "") : "";
  const pairs = shown
    .filter((key) => key !== "__name__" && set[key] !== undefined)
    .map((key) => `${key}="${set[key]}"`);
  if (pairs.length === 0) return metric || "{}";
  return `${metric}{${pairs.join(", ")}}`;
}

/** A stable identity for a label set, independent of key order. */
export function labelKey(set: LabelSet): string {
  return Object.keys(set)
    .sort()
    .map((key) => `${key}=${set[key]}`)
    .join("\u0000");
}

export function grafanaExploreUrl(
  datasource: "prometheus" | "loki",
  expr: string,
  from: string,
): string {
  const panes = {
    a: {
      datasource,
      queries: [
        { refId: "A", expr, datasource: { type: datasource, uid: datasource } },
      ],
      range: { from: `now-${from}`, to: "now" },
    },
  };
  const params = new URLSearchParams({
    schemaVersion: "1",
    orgId: "1",
    panes: JSON.stringify(panes),
  });
  return `${GRAFANA_URL}/explore?${params.toString()}`;
}

export interface StarterQuery {
  id: string;
  label: string;
  query: string;
}

export const STARTER_QUERIES: readonly StarterQuery[] = [
  {
    id: "cpu",
    label: "Host CPU",
    query:
      '100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))',
  },
  {
    id: "memory",
    label: "Host memory",
    query:
      "100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)",
  },
  {
    id: "disk",
    label: "Disk fill",
    query: "node:filesystem_usage:percent",
  },
  {
    id: "disk-projection",
    label: "Disk free in 24h",
    query:
      'predict_linear(node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs|devtmpfs|nsfs|autofs|ramfs",mountpoint!~"/run.*|/boot.*|/snap.*"}[6h], 24 * 3600)',
  },
  {
    id: "container-memory",
    label: "Container memory",
    query:
      'topk(10, sum by (name) (container_memory_working_set_bytes{name!=""}))',
  },
  {
    id: "api-requests",
    label: "API requests",
    query: 'sum by (route) (rate(http_requests_total{job="api"}[5m]))',
  },
  {
    id: "api-latency",
    label: "API p95",
    query:
      'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job="api"}[5m])))',
  },
  {
    id: "sentinel",
    label: "Sentinel checks up",
    query: "min by (area, check) (forge_health_check_up)",
  },
];

export const DEFAULT_METRIC_QUERY = STARTER_QUERIES[0]?.query ?? "up";

// ---- Alerts and silences ----

/** The always-firing heartbeat to Better Stack; never something to look at. */
export function isHeartbeat(
  alert: Pick<ObservabilityAlert, "labels">,
): boolean {
  return alert.labels.heartbeat === "true";
}

/** Firing, not silenced or inhibited, and not the heartbeat. */
export function isFiring(alert: ObservabilityAlert): boolean {
  return alert.state === "active" && !isHeartbeat(alert);
}

/** `page` is critical; any other severity, or none, is a warning. */
export function alertSeverity(
  alert: Pick<ObservabilityAlert, "severity">,
): "critical" | "warning" {
  return alert.severity === "page" ? "critical" : "warning";
}

export type MatcherOperator = "=" | "!=" | "=~" | "!~";
export const MATCHER_OPERATORS: readonly MatcherOperator[] = [
  "=",
  "!=",
  "=~",
  "!~",
];

export function matcherOperator(
  matcher: Pick<ObservabilityMatcher, "isEqual" | "isRegex">,
): MatcherOperator {
  if (matcher.isRegex) return matcher.isEqual ? "=~" : "!~";
  return matcher.isEqual ? "=" : "!=";
}

export function operatorFlags(operator: MatcherOperator): {
  isEqual: boolean;
  isRegex: boolean;
} {
  return {
    isEqual: operator === "=" || operator === "=~",
    isRegex: operator === "=~" || operator === "!~",
  };
}

function quote(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
}

/** `name="value"`, `name!~"re"`: PromQL selector syntax. */
export function formatMatcher(matcher: ObservabilityMatcher): string {
  return `${matcher.name}${matcherOperator(matcher)}${quote(matcher.value)}`;
}

const MATCHER =
  /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(=~|!~|!=|=)\s*"((?:[^"\\]|\\.)*)"\s*$/;

/** The inverse of `formatMatcher`; null for anything else. */
export function parseMatcher(text: string): ObservabilityMatcher | null {
  const match = MATCHER.exec(text);
  if (!match) return null;
  const [, name = "", operator = "=", raw = ""] = match;
  const value = raw.replace(/\\(.)/g, (_, char: string) =>
    char === "n" ? "\n" : char,
  );
  return {
    name,
    value,
    ...operatorFlags(operator as MatcherOperator),
  };
}

/** Equality matchers for every label of an alert, alertname first. */
export function matchersForLabels(labels: LabelSet): ObservabilityMatcher[] {
  return Object.keys(labels)
    .sort((a, b) =>
      a === "alertname" ? -1 : b === "alertname" ? 1 : a.localeCompare(b),
    )
    .map((name) => ({
      name,
      value: labels[name] ?? "",
      isEqual: true,
      isRegex: false,
    }));
}

/** An anchored regex as Alertmanager compiles it, or null when it does not compile. */
export function compileMatcherRegex(value: string): RegExp | null {
  try {
    return new RegExp(`^(?:${value})$`);
  } catch {
    return null;
  }
}

/**
 * Whether one matcher matches a label set the way Alertmanager decides it: a
 * missing label is the empty string, regexes are anchored, and a regex that
 * does not compile matches nothing.
 */
export function matcherMatches(
  matcher: ObservabilityMatcher,
  labels: LabelSet,
): boolean {
  const actual = labels[matcher.name] ?? "";
  let hit: boolean;
  if (matcher.isRegex) {
    const pattern = compileMatcherRegex(matcher.value);
    if (!pattern) return false;
    hit = pattern.test(actual);
  } else {
    hit = actual === matcher.value;
  }
  return matcher.isEqual ? hit : !hit;
}

/** Every matcher holds; an empty list matches nothing. */
export function silenceMatches(
  matchers: readonly ObservabilityMatcher[],
  labels: LabelSet,
): boolean {
  return (
    matchers.length > 0 &&
    matchers.every((matcher) => matcherMatches(matcher, labels))
  );
}

export interface MatcherIssue {
  index: number;
  field: "name" | "value";
  message: string;
}

const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Problems Alertmanager would refuse a silence for: a bad label name, a regex
 * that does not compile, and a list whose every matcher also matches the empty
 * string (it would silence every alert). `index` -1 is the whole list.
 */
export function matcherIssues(
  matchers: readonly ObservabilityMatcher[],
): MatcherIssue[] {
  const issues: MatcherIssue[] = [];
  matchers.forEach((matcher, index) => {
    if (!LABEL_NAME.test(matcher.name)) {
      issues.push({
        index,
        field: "name",
        message: matcher.name ? "Invalid label name" : "Label required",
      });
    }
    if (matcher.isRegex && compileMatcherRegex(matcher.value) === null) {
      issues.push({ index, field: "value", message: "Invalid regex" });
    }
  });
  if (matchers.length === 0) {
    issues.push({ index: -1, field: "name", message: "Add a matcher" });
  } else if (matchers.every((matcher) => matcherMatches(matcher, {}))) {
    issues.push({
      index: -1,
      field: "value",
      message: "Every matcher matches an empty label: this silences everything",
    });
  }
  return issues;
}

export const SILENCE_PRESETS = [
  { value: "1h", label: "1h", ms: 3_600_000 },
  { value: "4h", label: "4h", ms: 14_400_000 },
  { value: "1d", label: "1d", ms: 86_400_000 },
  { value: "7d", label: "7d", ms: 604_800_000 },
] as const;
export type SilencePreset = (typeof SILENCE_PRESETS)[number]["value"];

export function presetEnd(preset: SilencePreset, now: number): number {
  const entry = SILENCE_PRESETS.find((item) => item.value === preset);
  return now + (entry?.ms ?? 3_600_000);
}

/** `YYYY-MM-DDTHH:mm` in local time, for a datetime-local input. */
export function toLocalInput(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The alerts a silence currently covers, heartbeat included. */
export function silencedAlerts(
  silence: Pick<ObservabilitySilence, "matchers">,
  alerts: readonly ObservabilityAlert[],
): ObservabilityAlert[] {
  return alerts.filter((alert) =>
    silenceMatches(silence.matchers, alert.labels),
  );
}

/** `<1m`, `12m`, `3h 5m`, `2d 4h`: a duration for "ends in" and "lasts". */
export function formatSpan(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes % 60;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest ? `${days}d ${rest}h` : `${days}d`;
}

// ---- Logs ----

export interface LogRow {
  /** Unique across pages: stream, nanosecond time and line. */
  id: string;
  ts: number;
  tsNs: string;
  line: string;
  labels: LabelSet;
  stream: string;
}

/** Every entry of every stream, oldest first; ties keep stream order. */
export function flattenStreams(
  streams: readonly ObservabilityLogStream[],
): LogRow[] {
  const rows: LogRow[] = [];
  for (const stream of streams) {
    const key = labelKey(stream.labels);
    for (const entry of stream.entries) {
      rows.push({
        id: `${key}\u0001${entry.tsNs}\u0001${entry.line}`,
        ts: entry.ts,
        tsNs: entry.tsNs,
        line: entry.line,
        labels: stream.labels,
        stream: key,
      });
    }
  }
  return rows.sort((a, b) => compareNs(a.tsNs, b.tsNs));
}

/** Orders two nanosecond strings numerically without losing precision. */
export function compareNs(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Two pages of rows as one, oldest first, without repeats; `cap` keeps the newest. */
export function mergeLogRows(
  current: readonly LogRow[],
  incoming: readonly LogRow[],
  cap = 5_000,
  keep: "newest" | "oldest" = "newest",
): LogRow[] {
  const seen = new Set(current.map((row) => row.id));
  const merged = [...current];
  for (const row of incoming) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    merged.push(row);
  }
  merged.sort((a, b) => compareNs(a.tsNs, b.tsNs));
  if (merged.length <= cap) return merged;
  return keep === "newest" ? merged.slice(-cap) : merged.slice(0, cap);
}

/**
 * The `end` (unix seconds, millisecond precision) that pages to entries older
 * than `tsNs`. Loki's end is exclusive and the API keeps milliseconds, so this
 * is the start of the next millisecond: the oldest millisecond is fetched
 * again, and `mergeLogRows` drops what was already shown.
 */
export function olderPageEnd(tsNs: string): string {
  const ms = BigInt(tsNs) / BigInt(1_000_000) + BigInt(1);
  return msToSeconds(ms);
}

/** The `start` that fetches entries from `tsNs`'s millisecond on. */
export function newerPageStart(tsNs: string): string {
  return msToSeconds(BigInt(tsNs) / BigInt(1_000_000));
}

function msToSeconds(ms: bigint): string {
  const whole = ms / BigInt(1_000);
  const fraction = (ms % BigInt(1_000)).toString().padStart(3, "0");
  return `${whole}.${fraction}`;
}

export type LogLevel = "error" | "warn" | "info" | "debug" | null;

const LEVEL_WORDS: Record<string, Exclude<LogLevel, null>> = {
  fatal: "error",
  panic: "error",
  critical: "error",
  crit: "error",
  error: "error",
  err: "error",
  warning: "warn",
  warn: "warn",
  info: "info",
  notice: "info",
  debug: "debug",
  trace: "debug",
};

/**
 * A line's level: a `level`/`detected_level` label wins, then a structured
 * `"level":"…"` or `level=…` field, then a bare ERROR/WARN word.
 */
export function logLevel(line: string, labels: LabelSet = {}): LogLevel {
  const label = (labels.level ?? labels.detected_level ?? "").toLowerCase();
  if (LEVEL_WORDS[label]) return LEVEL_WORDS[label] ?? null;
  const field =
    /"(?:level|severity|lvl)"\s*:\s*"?([A-Za-z]+)/i.exec(line) ??
    /\b(?:level|severity|lvl)=["']?([A-Za-z]+)/i.exec(line);
  const word = field?.[1]?.toLowerCase();
  if (word && LEVEL_WORDS[word]) return LEVEL_WORDS[word] ?? null;
  if (/\b(error|fatal|panic|exception|uncaught)\b/i.test(line)) return "error";
  if (/\b(warn|warning)\b/i.test(line)) return "warn";
  return null;
}

export const LOG_RANGES = [
  { value: "5m", seconds: 300 },
  { value: "15m", seconds: 900 },
  { value: "1h", seconds: 3_600 },
  { value: "6h", seconds: 21_600 },
  { value: "24h", seconds: 86_400 },
  { value: "7d", seconds: 604_800 },
] as const;
export type LogRange = (typeof LOG_RANGES)[number]["value"];
export const DEFAULT_LOG_RANGE: LogRange = "1h";

export function logRange(raw: string): LogRange {
  return (
    LOG_RANGES.find((range) => range.value === raw)?.value ?? DEFAULT_LOG_RANGE
  );
}

export function logRangeSeconds(range: LogRange): number {
  return LOG_RANGES.find((entry) => entry.value === range)?.seconds ?? 3_600;
}

/**
 * A first LogQL query from the label names Loki knows: the API's own job when
 * there is one, else the first job, else any stream of the first label.
 */
export function defaultLogQuery(
  labels: readonly string[],
  jobs: readonly string[],
): string {
  if (jobs.includes("api")) return '{job="api"}';
  const job = jobs[0];
  if (job) return `{job="${job}"}`;
  const label = labels.find((name) => !name.startsWith("__"));
  return label ? `{${label}=~".+"}` : '{job=~".+"}';
}

export const NEW_SILENCE_PATH = "/observability/alerts/silences/new";

/** The new-silence page prefilled with these matchers (as `m` params) and comment. */
export function silenceHref(
  matchers: readonly ObservabilityMatcher[],
  comment?: string,
): string {
  const params = new URLSearchParams();
  for (const matcher of matchers) params.append("m", formatMatcher(matcher));
  if (comment) params.set("comment", comment);
  const query = params.toString();
  return query ? `${NEW_SILENCE_PATH}?${query}` : NEW_SILENCE_PATH;
}
