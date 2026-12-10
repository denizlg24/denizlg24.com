import {
  type JobProperties,
  jobProperties,
  type SettingValue,
} from "@repo/schemas/platform";
import { z } from "zod";

/** A job as the legacy picron serves it on `GET /api/jobs`. */
export const legacyJobSchema = z.object({
  name: z.string(),
  expression: z.string(),
  url: z.string(),
  method: z.string().default("GET"),
  headers: z.record(z.string(), z.string()).nullish(),
  body: z.string().nullish(),
  enabled: z.boolean().optional(),
  timeout: z.number().nullish(),
});
export type LegacyJob = z.infer<typeof legacyJobSchema>;

export interface GroupRule {
  prefix: string;
  group: string;
}

/** `https://denizlg24.com/api/cron=denizlg24-prod`; the group is after the last `=`. */
export function parseGroupRule(raw: string): GroupRule {
  const index = raw.lastIndexOf("=");
  if (index < 1 || index === raw.length - 1) {
    throw new Error(`--group-for expects <url-prefix>=<group>, got "${raw}"`);
  }
  return { prefix: raw.slice(0, index), group: raw.slice(index + 1) };
}

const SECRET_HEADER =
  /authorization|token|secret|key|password|passwd|cookie|signature|credential|auth/i;

/** By name, or by the shape of the value: a bearer or basic credential. */
export function isSecretHeader(name: string, value: string): boolean {
  return SECRET_HEADER.test(name) || /^(bearer|basic)\s+\S/i.test(value);
}

export function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  const named = /^[a-z]/.test(slug) ? slug : `job-${slug}`;
  if (named.length >= 2) return named.replace(/-+$/, "") || "job";
  return named === "" ? "job" : `${named}-job`;
}

export interface PlannedSecret {
  group: string;
  vault: string;
  name: string;
  value: string;
  header: string;
  usedBy: string[];
}

/** A job whose url or body carries credential-looking material that stays in plaintext. */
export interface PlaintextWarning {
  job: string;
  where: string[];
}

export interface PlannedJob {
  group: string;
  name: string;
  source: string;
  properties: JobProperties;
}

export interface SkippedJob {
  source: string;
  url: string;
  reason: string;
}

export interface ImportPlan {
  jobs: PlannedJob[];
  secrets: PlannedSecret[];
  skipped: SkippedJob[];
  warnings: PlaintextWarning[];
}

export interface ImportOptions {
  rules: readonly GroupRule[];
  timeZone: string;
  vaultFor?: (group: string) => string;
}

const CREDENTIAL_NAME =
  /token|key|secret|signature|password|passwd|auth|credential|^sig$/i;
const BODY_CREDENTIAL = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/i;

function credentialFields(value: unknown, path: string, depth: number) {
  const found: string[] = [];
  if (depth > 5 || typeof value !== "object" || value === null) return found;
  for (const [key, child] of Object.entries(value)) {
    const here = path === "" ? key : `${path}.${key}`;
    if (
      CREDENTIAL_NAME.test(key) &&
      (typeof child === "string" || typeof child === "number") &&
      String(child) !== ""
    ) {
      found.push(here);
    } else {
      found.push(...credentialFields(child, here, depth + 1));
    }
  }
  return found;
}

function bodyJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/**
 * Where a job's url or body holds something that looks like a credential.
 * Only locations come back, never values: the owner moves them by hand.
 */
export function plaintextCredentialSites(job: LegacyJob): string[] {
  const where: string[] = [];
  try {
    const url = new URL(job.url);
    if (url.username !== "" || url.password !== "") {
      where.push("url userinfo");
    }
    for (const [key, value] of url.searchParams) {
      if (value !== "" && CREDENTIAL_NAME.test(key)) {
        where.push(`url query parameter "${key}"`);
      }
    }
  } catch {
    // an unparseable url is reported as skipped by the schema, not here
  }
  const body = job.body ?? "";
  if (body !== "") {
    const json = bodyJson(body);
    const fields =
      json === null
        ? credentialFields(Object.fromEntries(new URLSearchParams(body)), "", 0)
        : credentialFields(json, "", 0);
    for (const field of fields) where.push(`body field "${field}"`);
    if (BODY_CREDENTIAL.test(body)) where.push("body bearer/basic credential");
  }
  return [...new Set(where)];
}

function groupFor(url: string, rules: readonly GroupRule[]): string | null {
  const matching = rules
    .filter((rule) => url.startsWith(rule.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  return matching[0]?.group ?? null;
}

/**
 * Turns legacy picron jobs into job resources. Every secret-looking header
 * value moves into the target group's vault and is replaced by an `@vault`
 * reference; identical values share one secret so a rotation is one write.
 * Jobs are always created disabled: the owner enables them after comparing a
 * tick against the old one.
 */
export function planPicronImport(
  legacy: readonly LegacyJob[],
  options: ImportOptions,
): ImportPlan {
  const vaultFor = options.vaultFor ?? ((group: string) => `${group}-kv`);
  const jobs: PlannedJob[] = [];
  const skipped: SkippedJob[] = [];
  const warnings: PlaintextWarning[] = [];
  const secrets: PlannedSecret[] = [];
  const secretByValue = new Map<string, PlannedSecret>();
  const takenSecrets = new Set<string>();
  const takenJobs = new Set<string>();

  for (const job of legacy) {
    const group = groupFor(job.url, options.rules);
    if (group === null) {
      skipped.push({
        source: job.name,
        url: job.url,
        reason: "no --group-for rule matches",
      });
      continue;
    }
    const vault = vaultFor(group);
    let name = slugify(job.name);
    for (let n = 2; takenJobs.has(`${group}/${name}`); n++) {
      name = `${slugify(job.name).slice(0, 52)}-${n}`;
    }
    takenJobs.add(`${group}/${name}`);

    const headers: Record<string, SettingValue> = {};
    for (const [header, value] of Object.entries(job.headers ?? {})) {
      if (!isSecretHeader(header, value)) {
        headers[header] = { kind: "plain", value };
        continue;
      }
      const key = `${vault}\0${value}`;
      let secret = secretByValue.get(key);
      if (!secret) {
        let secretName = `${name}-${slugify(header)}`.slice(0, 126);
        for (let n = 2; takenSecrets.has(`${vault}/${secretName}`); n++) {
          secretName = `${name}-${slugify(header)}-${n}`.slice(0, 126);
        }
        takenSecrets.add(`${vault}/${secretName}`);
        secret = {
          group,
          vault,
          name: secretName,
          value,
          header,
          usedBy: [],
        };
        secretByValue.set(key, secret);
        secrets.push(secret);
      }
      secret.usedBy.push(`${group}/${name}`);
      headers[header] = { kind: "vault", vault, secret: secret.name };
    }

    const parsed = jobProperties.safeParse({
      schedule: { expression: job.expression, timeZone: options.timeZone },
      target: {
        kind: "url",
        url: job.url,
        method: job.method.toUpperCase(),
        headers,
        body: job.body ? job.body : null,
      },
      ...(job.timeout && job.timeout > 0
        ? { timeoutMs: Math.max(1_000, Math.round(job.timeout * 1_000)) }
        : {}),
      enabled: false,
    });
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      skipped.push({
        source: job.name,
        url: job.url,
        reason: `${first?.path.join(".") ?? "job"}: ${first?.message ?? "invalid"}`,
      });
      takenJobs.delete(`${group}/${name}`);
      continue;
    }
    jobs.push({ group, name, source: job.name, properties: parsed.data });
    const where = plaintextCredentialSites(job);
    if (where.length > 0) warnings.push({ job: `${group}/${name}`, where });
  }

  // A secret only a skipped job wanted has no reason to be written.
  const used = new Set(jobs.map((job) => `${job.group}/${job.name}`));
  return {
    jobs,
    secrets: secrets.filter((secret) =>
      secret.usedBy.some((id) => used.has(id)),
    ),
    skipped,
    warnings,
  };
}

function secretKey(group: string, vault: string, name: string): string {
  return `${group}\0${vault}\0${name}`;
}

/**
 * Gives every secret a name that is free in its vault and rewrites the
 * `@vault` references to match, so an import never adds a version to a secret
 * that already exists. A taken name gets `-2`, `-3`, ...
 */
export async function avoidSecretCollisions(
  plan: ImportPlan,
  exists: (group: string, vault: string, name: string) => Promise<boolean>,
): Promise<ImportPlan> {
  const claimed = new Set(
    plan.secrets.map((secret) =>
      secretKey(secret.group, secret.vault, secret.name),
    ),
  );
  const renamed = new Map<string, string>();
  const secrets: PlannedSecret[] = [];
  for (const secret of plan.secrets) {
    let name = secret.name;
    for (let n = 1; ; ) {
      const taken =
        name !== secret.name &&
        claimed.has(secretKey(secret.group, secret.vault, name));
      if (!taken && !(await exists(secret.group, secret.vault, name))) break;
      n += 1;
      const suffix = `-${n}`;
      name = `${secret.name.slice(0, 126 - suffix.length)}${suffix}`;
    }
    claimed.add(secretKey(secret.group, secret.vault, name));
    renamed.set(secretKey(secret.group, secret.vault, secret.name), name);
    secrets.push({ ...secret, name });
  }
  const jobs = plan.jobs.map((job) => {
    const { target } = job.properties;
    if (target.kind === "exec") return job;
    const headers: Record<string, SettingValue> = {};
    for (const [header, value] of Object.entries(target.headers)) {
      const fresh =
        value.kind === "vault"
          ? renamed.get(secretKey(job.group, value.vault, value.secret))
          : undefined;
      headers[header] =
        value.kind === "vault" && fresh !== undefined
          ? { ...value, secret: fresh }
          : value;
    }
    return {
      ...job,
      properties: { ...job.properties, target: { ...target, headers } },
    };
  });
  return { ...plan, jobs, secrets };
}
