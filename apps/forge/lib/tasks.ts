import {
  parseTaskConfig,
  type SafeScheduledTask,
  type SafeTaskRun,
  TASK_CONFIG_SCHEMAS,
  TASK_TYPES,
  type TaskConfig,
  type TaskRunStatus,
  type TaskType,
} from "@repo/schemas/cloud";
import { z } from "zod";

export const TASK_GROUPS = [
  "Backups",
  "Storage",
  "Forge",
  "Host",
  "Monitoring",
] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];

export const TASK_TYPE_META: Record<
  TaskType,
  { label: string; group: TaskGroup; cron: string }
> = {
  backup_postgres: {
    label: "Postgres backup",
    group: "Backups",
    cron: "0 3 * * *",
  },
  backup_mongodb: {
    label: "Mongo backup",
    group: "Backups",
    cron: "15 3 * * *",
  },
  backup_files: { label: "Files backup", group: "Backups", cron: "30 3 * * *" },
  backup_all: { label: "Full backup", group: "Backups", cron: "0 3 * * *" },
  tiering_pass: { label: "Tiering pass", group: "Storage", cron: "0 4 * * *" },
  namespace_scan: {
    label: "Namespace scan",
    group: "Storage",
    cron: "0 2 * * *",
  },
  namespace_tiering: {
    label: "Namespace tiering",
    group: "Storage",
    cron: "0 4 * * *",
  },
  namespace_checksum: {
    label: "Checksum backfill",
    group: "Storage",
    cron: "0 1 * * *",
  },
  thumbnail_backfill: {
    label: "Thumbnail backfill",
    group: "Storage",
    cron: "0 5 * * *",
  },
  thumbnail_gc: { label: "Thumbnail GC", group: "Storage", cron: "0 6 * * 0" },
  forge_gc: { label: "Forge GC", group: "Forge", cron: "0 * * * *" },
  forge_reboot: { label: "Reboot Forge", group: "Forge", cron: "0 3 * * 0" },
  forge_recovery_publish: {
    label: "Recovery publish",
    group: "Forge",
    cron: "30 * * * *",
  },
  domain_verification: {
    label: "Domain verification",
    group: "Forge",
    cron: "*/15 * * * *",
  },
  restart_container: {
    label: "Restart containers",
    group: "Host",
    cron: "0 4 * * *",
  },
  reboot_server: { label: "Reboot Pi", group: "Host", cron: "0 2 * * 0" },
  run_command: { label: "Command", group: "Host", cron: "0 * * * *" },
  metrics_rollup: {
    label: "Metrics rollup",
    group: "Monitoring",
    cron: "0 * * * *",
  },
};

/** Task types in picker order: by group, then as listed above. */
export const ORDERED_TASK_TYPES: readonly TaskType[] = TASK_GROUPS.flatMap(
  (group) => TASK_TYPES.filter((type) => TASK_TYPE_META[type].group === group),
);

/** Types that take the host or its containers down; never run from one keystroke. */
export const DISRUPTIVE_TASK_TYPES: ReadonlySet<TaskType> = new Set([
  "forge_reboot",
  "reboot_server",
  "restart_container",
  "run_command",
]);

export function isTaskType(value: string): value is TaskType {
  return TASK_TYPES.some((type) => type === value);
}

/** The type's label, numbered past any name already taken: `Forge GC 2`. */
export function suggestTaskName(
  type: TaskType,
  taken: readonly string[],
): string {
  const base = TASK_TYPE_META[type].label;
  const names = new Set(taken.map((name) => name.trim().toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  for (let index = 2; ; index++) {
    const candidate = `${base} ${index}`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
}

export type RunOutcome = TaskRunStatus | "never";

export const RUN_OUTCOMES: readonly RunOutcome[] = [
  "failed",
  "running",
  "pending",
  "completed",
  "never",
];

export const RUN_OUTCOME_LABELS: Record<RunOutcome, string> = {
  failed: "Failed",
  running: "Running",
  pending: "Pending",
  completed: "Completed",
  never: "Never run",
};

export function runOutcome(run: SafeTaskRun | undefined): RunOutcome {
  return run ? run.status : "never";
}

/** Milliseconds from start to end, or to `now` while it runs; null before it starts. */
export function runDurationMs(run: SafeTaskRun, now: number): number | null {
  if (!run.startedAt) return null;
  const started = Date.parse(run.startedAt);
  const ended = run.completedAt ? Date.parse(run.completedAt) : now;
  if (Number.isNaN(started) || Number.isNaN(ended)) return null;
  return Math.max(0, ended - started);
}

export function isActive(run: SafeTaskRun | undefined): boolean {
  return run?.status === "running" || run?.status === "pending";
}

/** The latest run per task id. */
/**
 * A task without a schedule runs once and stays behind as a disabled row. It is
 * listed while it runs or still waits for its time; its run stays in Activity.
 */
export function isListedTask(
  task: SafeScheduledTask,
  latestRun: SafeTaskRun | undefined,
): boolean {
  return task.cronExpression !== null || task.enabled || isActive(latestRun);
}

export function latestRunByTask(
  runs: readonly SafeTaskRun[],
): Map<string, SafeTaskRun> {
  const latest = new Map<string, SafeTaskRun>();
  for (const run of runs) {
    const current = latest.get(run.taskId);
    if (!current || Date.parse(run.createdAt) > Date.parse(current.createdAt)) {
      latest.set(run.taskId, run);
    }
  }
  return latest;
}

export const TASK_SORTS = [
  "name",
  "type",
  "next",
  "last",
  "duration",
  "enabled",
] as const;
export type TaskSort = (typeof TASK_SORTS)[number];

export function taskSortValue(
  task: SafeScheduledTask,
  run: SafeTaskRun | undefined,
  key: TaskSort,
  now: number,
): string | number | null {
  switch (key) {
    case "name":
      return task.name.toLowerCase();
    case "type":
      return `${TASK_TYPE_META[task.type].label}\u0000${task.name.toLowerCase()}`;
    case "next":
      return task.enabled && task.nextRunAt ? Date.parse(task.nextRunAt) : null;
    case "last":
      return run ? Date.parse(run.startedAt ?? run.createdAt) : null;
    case "duration":
      return run ? runDurationMs(run, now) : null;
    case "enabled":
      return task.enabled ? 0 : 1;
  }
}

// ---------------------------------------------------------------- config

export type TaskConfigKey = keyof TaskConfig;
export type ConfigValue =
  | number
  | boolean
  | string
  | string[]
  | Record<string, string>;
/** A config being edited: the fields set, by key. */
export type ConfigDraft = Partial<Record<TaskConfigKey, ConfigValue>>;

type FieldFormat = "bytes" | "ms";

interface FieldMeta {
  label: string;
  /** After a number: `%`, `days`, `files`. */
  suffix?: string;
  format?: FieldFormat;
  /** Holds absolute paths (a string, or each entry of a list). */
  path?: boolean;
  /** What an unset optional number starts at when it is first edited. */
  suggest?: number;
}

const FIELD_META: Record<TaskConfigKey, FieldMeta> = {
  retentionCount: { label: "Retention", suffix: "copies" },
  containerNames: { label: "Containers" },
  compress: { label: "Compress" },
  databases: { label: "Database" },
  sourcePaths: { label: "Source paths", path: true },
  dryRun: { label: "Dry run" },
  ssdStoragePath: { label: "SSD path", path: true },
  hddStoragePath: { label: "HDD path", path: true },
  highWatermarkPercent: { label: "High watermark", suffix: "%" },
  targetWatermarkPercent: { label: "Target watermark", suffix: "%" },
  minAgeDays: { label: "Minimum age", suffix: "days" },
  minSizeBytes: { label: "Minimum size", format: "bytes" },
  batchCap: { label: "Batch cap", suffix: "per run" },
  rawRetentionHours: { label: "Raw retention", suffix: "h" },
  rollupRetentionDays: { label: "Rollup retention", suffix: "days" },
  diskUsagePercent: { label: "Disk warning", suffix: "%" },
  diskCriticalPercent: { label: "Disk critical", suffix: "%" },
  memoryUsagePercent: { label: "Memory", suffix: "%" },
  temperatureCelsius: { label: "Temperature", suffix: "°C" },
  notifyServiceDown: { label: "Service down" },
  notifyOom: { label: "OOM kills" },
  notifyCrashLoop: { label: "Crash loops" },
  crashLoopRestarts: { label: "Crash loop restarts", suffix: "restarts" },
  apiErrorRatePercent: { label: "API error rate", suffix: "%" },
  authFailureBurstCount: { label: "Sign-in failures", suffix: "failures" },
  lookbackMinutes: { label: "Lookback", suffix: "min" },
  throttleMinutes: { label: "Throttle", suffix: "min" },
  command: { label: "Command" },
  args: { label: "Arguments" },
  cwd: { label: "Working directory", path: true },
  env: { label: "Environment" },
  timeoutMs: { label: "Timeout", format: "ms" },
  allowReap: { label: "Reap" },
  maxEntries: { label: "Max entries", suffix: "entries", suggest: 1_000_000 },
  placementLookahead: {
    label: "Placement lookahead",
    suffix: "rows",
    suggest: 500,
  },
  maxFiles: { label: "Max files", suffix: "files" },
  maxBytes: { label: "Max bytes", format: "bytes" },
  timeBudgetMinutes: { label: "Time budget", suffix: "min" },
  imageRetention: { label: "Images kept", suffix: "per target" },
  logRetentionDays: { label: "Log retention", suffix: "days" },
  buildCacheMaxMb: { label: "Build cache cap", suffix: "MB" },
  buildCacheMaxAgeDays: { label: "Build cache age", suffix: "days" },
  builderPruneHours: { label: "Builder prune", suffix: "h" },
  diskLowPercent: { label: "Disk low", suffix: "% free" },
  maxDeployments: { label: "Max deployments", suffix: "per run" },
  drainTimeoutMinutes: { label: "Drain timeout", suffix: "min" },
};

function isConfigKey(key: string): key is TaskConfigKey {
  return key in FIELD_META;
}

export type ConfigFieldKind =
  | "number"
  | "boolean"
  | "string"
  | "list"
  | "record";

export interface ConfigField {
  key: TaskConfigKey;
  kind: ConfigFieldKind;
  label: string;
  suffix: string | null;
  format: FieldFormat | null;
  path: boolean;
  /** May be left unset. */
  optional: boolean;
  /** Integer-only numbers. */
  integer: boolean;
  min: number | null;
  max: number | null;
  /** The schema default, when it has one. */
  defaultValue: ConfigValue | undefined;
  suggest: number | null;
}

function asConfigValue(value: unknown): ConfigValue | undefined {
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    const strings = value.filter(
      (entry): entry is string => typeof entry === "string",
    );
    return strings.length === value.length ? strings : undefined;
  }
  if (value !== null && typeof value === "object") {
    const record: Record<string, string> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry !== "string") return undefined;
      record[key] = entry;
    }
    return record;
  }
  return undefined;
}

function describeField(key: TaskConfigKey, schema: z.ZodType): ConfigField {
  const meta = FIELD_META[key];
  let inner: z.core.$ZodType = schema;
  let optional = false;
  let defaultValue: ConfigValue | undefined;
  for (;;) {
    if (inner instanceof z.ZodOptional) {
      optional = true;
      inner = inner.unwrap();
    } else if (inner instanceof z.ZodDefault) {
      const parsed = inner.safeParse(undefined);
      if (parsed.success) defaultValue = asConfigValue(parsed.data);
      inner = inner.unwrap();
    } else {
      break;
    }
  }
  const kind: ConfigFieldKind =
    inner instanceof z.ZodNumber
      ? "number"
      : inner instanceof z.ZodBoolean
        ? "boolean"
        : inner instanceof z.ZodArray
          ? "list"
          : inner instanceof z.ZodRecord
            ? "record"
            : "string";
  const number = inner instanceof z.ZodNumber ? inner : null;
  const finite = (value: number | null | undefined) =>
    value === null || value === undefined || !Number.isFinite(value)
      ? null
      : value;
  return {
    key,
    kind,
    label: meta.label,
    suffix: meta.suffix ?? null,
    format: meta.format ?? null,
    path: meta.path === true,
    optional,
    integer: number?.isInt === true,
    min: finite(number?.minValue),
    // zod's .int() implies a safe-integer bound, which is no real limit.
    max:
      number?.maxValue !== undefined &&
      number.maxValue !== null &&
      number.maxValue >= Number.MAX_SAFE_INTEGER
        ? null
        : finite(number?.maxValue),
    defaultValue,
    suggest: meta.suggest ?? null,
  };
}

/** The editable fields of a task type, in the schema's order. */
export function taskConfigFields(type: TaskType): ConfigField[] {
  const schema = TASK_CONFIG_SCHEMAS[type];
  const fields: ConfigField[] = [];
  for (const [key, field] of Object.entries(schema.shape)) {
    if (isConfigKey(key) && field instanceof z.ZodType) {
      fields.push(describeField(key, field));
    }
  }
  return fields;
}

/** Fills each unset field the caller has a better value for than nothing. */
export interface ConfigPrefill {
  /** The API's tiering defaults, for `tiering_pass`. */
  tiering?: ConfigDraft;
}

/** What the files backups read when `sourcePaths` is unset. */
export const DEFAULT_SOURCE_PATHS = ["/data/ssd", "/data/hdd"] as const;

/**
 * A new task's config: every schema default, plus the values the server would
 * use for the fields it leaves optional, so nothing starts blank.
 */
export function defaultTaskConfig(
  type: TaskType,
  prefill: ConfigPrefill = {},
): ConfigDraft {
  const draft: ConfigDraft = {};
  for (const field of taskConfigFields(type)) {
    if (field.defaultValue !== undefined) {
      draft[field.key] = field.defaultValue;
      continue;
    }
    if (field.key === "sourcePaths") {
      draft.sourcePaths = [...DEFAULT_SOURCE_PATHS];
      continue;
    }
    if (field.key === "command") {
      draft.command = "uptime";
      continue;
    }
    if (type === "tiering_pass") {
      const value = prefill.tiering?.[field.key];
      if (value !== undefined) draft[field.key] = value;
    }
  }
  return draft;
}

/** A stored config as a draft: every field the server holds. */
export function draftFromConfig(config: TaskConfig): ConfigDraft {
  const draft: ConfigDraft = {};
  for (const [key, value] of Object.entries(config)) {
    if (!isConfigKey(key)) continue;
    const parsed = asConfigValue(value);
    if (parsed !== undefined) draft[key] = parsed;
  }
  return draft;
}

/** Sets one field; `undefined` unsets it. Never mutates `draft`. */
export function withConfigValue(
  draft: ConfigDraft,
  key: TaskConfigKey,
  value: ConfigValue | undefined,
): ConfigDraft {
  const next: ConfigDraft = { ...draft };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

export type ConfigCheck =
  | { ok: true; config: TaskConfig }
  | { ok: false; issues: Partial<Record<TaskConfigKey | "", string>> };

/**
 * The draft through the API's own schema for the type. On success, the full
 * config the API will store (defaults filled), which is what a write sends:
 * an update replaces the whole config. On failure, the first message per
 * top-level field; `""` holds an issue with no field.
 */
export function checkTaskConfig(
  type: TaskType,
  draft: ConfigDraft,
): ConfigCheck {
  try {
    return { ok: true, config: parseTaskConfig(type, draft) };
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    const issues: Partial<Record<TaskConfigKey | "", string>> = {};
    for (const issue of error.issues) {
      const head = issue.path[0];
      const key = typeof head === "string" && isConfigKey(head) ? head : "";
      const missing =
        key !== "" && issue.path.length === 1 && draft[key] === undefined;
      issues[key] ??= missing ? "Required" : issue.message;
    }
    return { ok: false, issues };
  }
}

// ---------------------------------------------------------------- units

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

/** `500MB`, `1.5 gb`, `2048` (bytes) to bytes; null when unreadable. */
export function parseSize(text: string): number | null {
  const match = text
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb)?$/);
  if (!match) return null;
  return Math.round(Number(match[1]) * (SIZE_UNITS[match[2] ?? "b"] ?? 1));
}

/** Bytes as the shortest exact size text `parseSize` reads back: `512GB`, `1536KB`. */
export function sizeInput(bytes: number): string {
  for (const unit of ["tb", "gb", "mb", "kb"] as const) {
    const factor = SIZE_UNITS[unit] ?? 1;
    if (bytes >= factor && bytes % factor === 0) {
      return `${bytes / factor}${unit.toUpperCase()}`;
    }
  }
  return String(bytes);
}

const DURATION_UNITS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

/** `90s`, `10m`, `1.5h`, `2500ms`, `2500` (ms) to milliseconds; null when unreadable. */
export function parseDuration(text: string): number | null {
  const match = text
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/);
  if (!match) return null;
  return Math.round(Number(match[1]) * (DURATION_UNITS[match[2] ?? "ms"] ?? 1));
}

/** Milliseconds as the largest whole unit `parseDuration` reads back: `10m`, `90s`. */
export function durationInput(ms: number): string {
  for (const unit of ["h", "m", "s"] as const) {
    const factor = DURATION_UNITS[unit] ?? 1;
    if (ms >= factor && ms % factor === 0) return `${ms / factor}${unit}`;
  }
  return `${ms}ms`;
}

/** Parses a number field's input in its own format; null when unreadable. */
export function parseFieldNumber(
  field: Pick<ConfigField, "format">,
  text: string,
): number | null {
  if (field.format === "bytes") return parseSize(text);
  if (field.format === "ms") return parseDuration(text);
  const trimmed = text.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** A number field's value as editable text in its own format. */
export function fieldNumberInput(
  field: Pick<ConfigField, "format">,
  value: number,
): string {
  if (field.format === "bytes") return sizeInput(value);
  if (field.format === "ms") return durationInput(value);
  return String(value);
}

/** `KEY=value` to an entry; null without a key. */
export function parseEnvLine(line: string): [string, string] | null {
  const index = line.indexOf("=");
  if (index <= 0) return null;
  const key = line.slice(0, index).trim();
  if (!key) return null;
  return [key, line.slice(index + 1)];
}
