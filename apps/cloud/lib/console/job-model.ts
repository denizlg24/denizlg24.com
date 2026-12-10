import {
  formatSettingValue,
  formatSiteReference,
  JOB_WRITABLE_KEYS,
  type JobProperties,
  jobProperties,
  parseSettingValue,
  parseSiteReference,
  type Resource,
  SCHEDULER_DEFAULT_BACKOFF_MS,
  SCHEDULER_DEFAULT_SLOT,
  SCHEDULER_DEFAULT_TIME_ZONE,
  SCHEDULER_DEFAULT_TIMEOUT_MS,
  type SchedulerJobMethod,
  type SettingValue,
} from "@repo/schemas/platform";
import { stableJson } from "./diff";
import { validateSettingValue } from "./settings-model";

export type JobResource = Extract<Resource, { type: "Deniz.Scheduler/jobs" }>;

export type TargetKind = "url" | "site" | "exec";

export interface HeaderRow {
  /** Stable across edits. */
  key: string;
  name: string;
  /** `@vault(kv/x)` or plain text. */
  raw: string;
}

/**
 * The job form's state. Numbers stay text while typed, so an unparseable
 * value reaches the schema and is named beside its field.
 */
export interface JobDraft {
  expression: string;
  timeZone: string;
  kind: TargetKind;
  url: string;
  method: SchedulerJobMethod;
  /** A site name in the job's own group. */
  site: string;
  slot: string;
  path: string;
  headers: HeaderRow[];
  /** Empty sends null. */
  body: string;
  command: string[];
  shell: boolean;
  timeoutMs: string;
  retryAttempts: string;
  retryBackoffMs: string;
  concurrency: "skip" | "allow";
  enabled: boolean;
  notifyAfter: string;
  notifyOnRecovery: boolean;
}

export const DEFAULT_METHOD: Record<
  Exclude<TargetKind, "exec">,
  SchedulerJobMethod
> = { url: "GET", site: "POST" };

let nextHeader = 0;

export function headerRow(name = "", raw = ""): HeaderRow {
  nextHeader += 1;
  return { key: `h${nextHeader}`, name, raw };
}

/** A new job's form: hourly, aimed at `site` when the group has one. */
export function newJobDraft(site: string | null): JobDraft {
  return {
    expression: "0 * * * *",
    timeZone: SCHEDULER_DEFAULT_TIME_ZONE,
    kind: site ? "site" : "url",
    url: "",
    method: site ? DEFAULT_METHOD.site : DEFAULT_METHOD.url,
    site: site ?? "",
    slot: SCHEDULER_DEFAULT_SLOT,
    path: "/",
    headers: [],
    body: "",
    command: [""],
    shell: false,
    timeoutMs: String(SCHEDULER_DEFAULT_TIMEOUT_MS),
    retryAttempts: "0",
    retryBackoffMs: String(SCHEDULER_DEFAULT_BACKOFF_MS),
    concurrency: "skip",
    enabled: true,
    notifyAfter: "3",
    notifyOnRecovery: false,
  };
}

function headerRows(headers: Readonly<Record<string, SettingValue>>) {
  return Object.entries(headers)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => headerRow(name, formatSettingValue(value)));
}

export function draftFromProperties(properties: JobProperties): JobDraft {
  const { target } = properties;
  const base = newJobDraft(null);
  const siteName =
    target.kind === "url" ? "" : (parseSiteReference(target.site)?.name ?? "");
  return {
    ...base,
    expression: properties.schedule.expression,
    timeZone: properties.schedule.timeZone,
    kind: target.kind,
    url: target.kind === "url" ? target.url : "",
    method: target.kind === "exec" ? base.method : target.method,
    site: siteName,
    slot: target.kind === "url" ? SCHEDULER_DEFAULT_SLOT : target.slot,
    path: target.kind === "site" ? target.path : "/",
    headers: target.kind === "exec" ? [] : headerRows(target.headers),
    body: target.kind === "exec" ? "" : (target.body ?? ""),
    command: target.kind === "exec" ? [...target.command] : [""],
    shell: target.kind === "exec" ? target.shell : false,
    timeoutMs: String(properties.timeoutMs),
    retryAttempts: String(properties.retry.attempts),
    retryBackoffMs: String(properties.retry.backoffMs),
    concurrency: properties.concurrency,
    enabled: properties.enabled,
    notifyAfter: String(properties.notify.afterConsecutiveFailures),
    notifyOnRecovery: properties.notify.onRecovery,
  };
}

function numberOrText(text: string): number | string {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) ? value : text;
}

function headersOf(rows: readonly HeaderRow[]): Record<string, SettingValue> {
  const headers: Record<string, SettingValue> = {};
  for (const row of rows) headers[row.name] = parseSettingValue(row.raw);
  return headers;
}

/** The writable job properties the draft describes, as the API takes them. */
export function propertiesFromDraft(draft: JobDraft): Record<string, unknown> {
  const site = formatSiteReference(draft.site);
  const target =
    draft.kind === "url"
      ? {
          kind: "url",
          url: draft.url,
          method: draft.method,
          headers: headersOf(draft.headers),
          body: draft.body === "" ? null : draft.body,
        }
      : draft.kind === "site"
        ? {
            kind: "site",
            site,
            slot: draft.slot,
            path: draft.path,
            method: draft.method,
            headers: headersOf(draft.headers),
            body: draft.body === "" ? null : draft.body,
          }
        : {
            kind: "exec",
            site,
            slot: draft.slot,
            command: draft.command,
            shell: draft.shell,
          };
  return {
    schedule: { expression: draft.expression, timeZone: draft.timeZone },
    target,
    timeoutMs: numberOrText(draft.timeoutMs),
    retry: {
      attempts: numberOrText(draft.retryAttempts),
      backoffMs: numberOrText(draft.retryBackoffMs),
    },
    concurrency: draft.concurrency,
    enabled: draft.enabled,
    notify: {
      afterConsecutiveFailures: numberOrText(draft.notifyAfter),
      onRecovery: draft.notifyOnRecovery,
    },
  };
}

const writableSchema = jobProperties.pick({
  schedule: true,
  target: true,
  timeoutMs: true,
  retry: true,
  concurrency: true,
  enabled: true,
  notify: true,
});

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;

/** Issue keys the form shows: `expression`, `url`, `command.0`, `header:<key>:name`, … */
export type JobIssues = Record<string, string>;

const PATH_KEY: Record<string, string> = {
  "schedule.expression": "expression",
  "schedule.timeZone": "timeZone",
  "target.url": "url",
  "target.site": "site",
  "target.slot": "slot",
  "target.path": "path",
  "target.body": "body",
  "target.command": "command",
  timeoutMs: "timeoutMs",
  "retry.attempts": "retryAttempts",
  "retry.backoffMs": "retryBackoffMs",
  "notify.afterConsecutiveFailures": "notifyAfter",
};

/**
 * Every problem with the draft, from the API's own job schema plus the
 * console's rules: header names unique and valid, header values plain or
 * `@vault(...)` only, and the site among `sites` (the group's own).
 */
export function jobIssues(
  draft: JobDraft,
  sites: readonly string[] | null,
): JobIssues {
  const issues: JobIssues = {};
  const parsed = writableSchema.safeParse(propertiesFromDraft(draft));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      const joined = path.join(".");
      if (path[0] === "target" && path[1] === "command" && path[2]) {
        issues[`command.${path[2]}`] ??= issue.message;
        continue;
      }
      if (path[0] === "target" && path[1] === "headers") continue;
      const key = PATH_KEY[joined] ?? "form";
      issues[key] ??= issue.message;
    }
  }
  if (draft.kind !== "url" && draft.site === "") issues.site = "Required";
  else if (draft.kind !== "url" && sites && !sites.includes(draft.site)) {
    issues.site = "No such site in this group";
  }
  if (draft.kind !== "exec") {
    const seen = new Set<string>();
    for (const row of draft.headers) {
      const name = row.name.toLowerCase();
      if (row.name === "") issues[`header:${row.key}:name`] = "Required";
      else if (!HEADER_NAME.test(row.name)) {
        issues[`header:${row.key}:name`] = "Not a header name";
      } else if (seen.has(name)) {
        issues[`header:${row.key}:name`] = "Already set";
      }
      seen.add(name);
      const value = parseSettingValue(row.raw);
      if (value.kind === "resource" || row.raw.startsWith("@resource(")) {
        issues[`header:${row.key}:value`] = "Plain or @vault(…) only";
      } else if (value.kind === "template") {
        issues[`header:${row.key}:value`] = "Plain or @vault(…) only";
      } else {
        const message = validateSettingValue(row.raw);
        if (message) issues[`header:${row.key}:value`] = message;
      }
    }
  }
  return issues;
}

/** The saved writable properties, read through the draft so defaults compare equal. */
export function savedWritable(properties: JobProperties) {
  return propertiesFromDraft(draftFromProperties(properties));
}

/**
 * A PATCH body with only the top-level keys that differ from `saved`; PATCH
 * merges the top level, so a nested change sends its whole parent.
 */
export function changedKeys(
  saved: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const change: Record<string, unknown> = {};
  for (const key of JOB_WRITABLE_KEYS) {
    if (stableJson(saved[key]) !== stableJson(next[key])) {
      change[key] = next[key];
    }
  }
  return change;
}

/** A target's one-line description: `POST /api/cron @ production`, the URL, or the argv. */
export function targetLine(properties: JobProperties): string {
  const { target } = properties;
  if (target.kind === "url") return `${target.method} ${target.url}`;
  if (target.kind === "site") return `${target.method} ${target.path}`;
  return target.command.join(" ");
}

/** The site a job calls; null for a url target. */
export function targetSite(properties: JobProperties): string | null {
  const { target } = properties;
  if (target.kind === "url") return null;
  return parseSiteReference(target.site)?.name ?? null;
}
