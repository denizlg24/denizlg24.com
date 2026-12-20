import {
  resourceNameSchema,
  type SettingValue,
  type Tags,
} from "@repo/schemas/platform";
import {
  type CreateSiteRequest,
  type SiteImportPropertiesInput,
  siteImportProperties,
} from "../product-schemas";

const NAME_MAX = 63;

function isValidName(name: string): boolean {
  return resourceNameSchema.safeParse(name).success;
}

/**
 * A repository or directory name as a resource name: lowercased, every run of
 * other characters a single `-`, leading characters up to the first letter
 * dropped, cut to 63 and trailing `-` trimmed. A one-letter result gets
 * `-site`; nothing usable gives "".
 */
export function slugifyName(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, NAME_MAX)
    .replace(/-+$/, "");
  if (slug === "") return "";
  return slug.length === 1 ? `${slug}-site` : slug;
}

/** `base`, else `base-2`, `base-3`, … cut to fit 63; "" when `base` is invalid. */
export function firstFreeName(
  base: string,
  taken: ReadonlySet<string>,
): string {
  if (!isValidName(base)) return "";
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, NAME_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return "";
}

/**
 * The name a site imported from `repo` gets: the repository's slug at the
 * root; in a subdirectory, the slug plus the directory's last segment
 * (`denizlg24.com` + `apps/cloud` → `denizlg24-com-cloud`), unless the
 * segment already ends the slug. Made unique against `taken`.
 */
export function deriveSiteName(
  repo: string,
  rootDirectory: string,
  taken: ReadonlySet<string>,
): string {
  const base = slugifyName(repo);
  const leaf = slugifyName(
    rootDirectory.split("/").filter(Boolean).at(-1) ?? "",
  );
  const name =
    leaf === "" || base === "" || base === leaf || base.endsWith(`-${leaf}`)
      ? base || leaf
      : `${base}-${leaf}`.slice(0, NAME_MAX).replace(/-+$/, "");
  return firstFreeName(name, taken);
}

export const GROUP_STAGES = [
  "prod",
  "staging",
  "dev",
  "preview",
  "test",
] as const;

/** The group a fresh import lands in: `<repo slug>-prod`. "" when unusable. */
export function deriveGroupName(repo: string): string {
  const base = slugifyName(repo);
  if (base === "") return "";
  const name = `${base.slice(0, NAME_MAX - 5).replace(/-+$/, "")}-prod`;
  return isValidName(name) ? name : "";
}

/**
 * Tags for a group created during import, read off its name: `shortn-prod` →
 * `{ product: "shortn", stage: "prod" }`. A name without a known stage suffix
 * gets no tags.
 */
export function groupTagsFromName(name: string): Tags {
  const match = new RegExp(`^(.+)-(${GROUP_STAGES.join("|")})$`).exec(name);
  if (!match?.[1] || !match[2]) return {};
  return { product: match[1], stage: match[2] };
}

/** One overridable build field: off means the preset decides. */
export interface Override {
  enabled: boolean;
  value: string;
}

/** What is sent for an override: the trimmed text when on and non-empty, else null. */
export function overrideValue(override: Override): string | null {
  if (!override.enabled) return null;
  const value = override.value.trim();
  return value === "" ? null : value;
}

/** What will run for one field, and whether the preset or the override decided it. */
export function effectiveValue(
  detected: string | null,
  override: Override,
): { value: string | null; source: "preset" | "override" } {
  const value = overrideValue(override);
  return value === null
    ? { value: detected, source: "preset" }
    : { value, source: "override" };
}

export const OVERRIDE_FIELDS = [
  "installCommand",
  "buildCommand",
  "startCommand",
  "dockerfilePath",
] as const;
export type OverrideField = (typeof OVERRIDE_FIELDS)[number];

export interface ImportForm {
  owner: string;
  repo: string;
  branch: string;
  /** Repository-relative, "" for the root. */
  rootDirectory: string;
  /** Preset id; null leaves it to detection at build time. */
  framework: string | null;
  projectSlug: string;
  overrides: Record<OverrideField, Override>;
  healthPath: string;
  memoryReservationMb: number;
  memoryLimitMb: number | null;
  cpuLimit: number;
}

/** A path as the API stores it: no leading, trailing or doubled `/`; "" is the root. */
export function normalizeDirectory(path: string): string {
  return path.split("/").filter(Boolean).join("/");
}

/** The site's properties for the create PUT. */
export function importProperties(form: ImportForm): SiteImportPropertiesInput {
  const directory = normalizeDirectory(form.rootDirectory);
  return {
    projectSlug: form.projectSlug,
    repository: {
      owner: form.owner,
      name: form.repo,
      productionBranch: form.branch,
    },
    rootDirectory: directory === "" ? null : directory,
    framework: form.framework,
    builder: "auto",
    runtime: null,
    runtimeVersion: null,
    healthPath: form.healthPath,
    memoryReservationMb: form.memoryReservationMb,
    memoryLimitMb: form.memoryLimitMb,
    cpuLimit: form.cpuLimit,
    autoDeploy: true,
    previewDeploys: true,
    installCommand: overrideValue(form.overrides.installCommand),
    buildCommand: overrideValue(form.overrides.buildCommand),
    startCommand: overrideValue(form.overrides.startCommand),
    dockerfilePath: overrideValue(form.overrides.dockerfilePath),
  };
}

/** The whole create body; `settings` only when there is at least one value. */
export function createSiteBody(
  form: ImportForm,
  values: Readonly<Record<string, SettingValue>>,
): CreateSiteRequest {
  const properties = importProperties(form);
  return Object.keys(values).length === 0
    ? { properties }
    : { properties, settings: { values: { ...values } } };
}

/**
 * Field issues for the site's properties under the API's create schema, keyed
 * by dotted path (`repository.productionBranch`, `memoryReservationMb`); the
 * first issue per path wins. Empty when the create would validate.
 */
export function siteIssues(form: ImportForm): Record<string, string> {
  const issues: Record<string, string> = {};
  const parsed = siteImportProperties.safeParse(importProperties(form));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String).join(".") || "properties";
      issues[path] ??= issue.message;
    }
  }
  if (
    form.memoryLimitMb !== null &&
    form.memoryLimitMb < form.memoryReservationMb
  ) {
    issues.memoryLimitMb ??= "Below the reservation";
  }
  return issues;
}

/** `apps/web` → `apps`; the root's parent is the root. */
export function parentDirectory(path: string): string {
  return normalizeDirectory(path).split("/").slice(0, -1).join("/");
}

/** Every ancestor of a directory, root first: `a/b` → `["", "a", "a/b"]`. */
export function directoryTrail(path: string): string[] {
  const parts = normalizeDirectory(path).split("/").filter(Boolean);
  return ["", ...parts.map((_, index) => parts.slice(0, index + 1).join("/"))];
}
