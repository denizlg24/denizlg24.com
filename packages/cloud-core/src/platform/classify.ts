import type {
  ClassificationManifest,
  SettingClass,
} from "@repo/schemas/platform";

/** Plan 039 §4.2. Case-insensitive: env names are conventionally upper case. */
const SECRET_KEY_PATTERN =
  /SECRET|KEY|TOKEN|PASSWORD|PASSWD|PRIVATE|CREDENTIAL|DSN|WEBHOOK|SALT|SEED|COOKIE|SESSION/i;
// Abbreviations, matched only as a whole `_`-separated word: BYPASS is not one.
const SECRET_WORD_PATTERN = /(^|_)(PASS|PWD|PASSPHRASE)($|_)/i;
const EMBEDDED_CREDENTIAL =
  /\/\/[^/\s"'@]*:[^/\s"'@]+@|(^|[?&;\s])(password|pwd|secret|access_?token|api_?key)=[^&;\s]+/i;
const TOKEN_PREFIX = /^(sk_|rk_|whsec_|ghp_|xox)/;
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

export type ClassificationReason = "key" | "userinfo" | "token-shape";

export interface Classification {
  class: SettingClass;
  /** Why a value is a secret; empty for plain. Never contains the value. */
  reasons: ClassificationReason[];
}

function hasUserinfo(value: string): boolean {
  // Multi-host and `jdbc:` connection strings are not URLs a parser accepts.
  if (EMBEDDED_CREDENTIAL.test(value)) return true;
  try {
    const url = new URL(value);
    return url.username !== "" || url.password !== "";
  } catch {
    return false;
  }
}

function hasTokenShape(value: string): boolean {
  return (
    TOKEN_PREFIX.test(value) ||
    JWT_SHAPE.test(value) ||
    value.includes("-----BEGIN ")
  );
}

export function classifyLiteral(key: string, value: string): Classification {
  const reasons: ClassificationReason[] = [];
  if (SECRET_KEY_PATTERN.test(key) || SECRET_WORD_PATTERN.test(key)) {
    reasons.push("key");
  }
  if (hasUserinfo(value)) reasons.push("userinfo");
  if (hasTokenShape(value)) reasons.push("token-shape");
  return { class: reasons.length > 0 ? "secret" : "plain", reasons };
}

export interface ClassifiableSite {
  targetId: string;
  group: string;
  site: string;
}

export interface ClassifiableLiteral {
  targetId: string;
  key: string;
  value: string;
}

export interface ClassificationReport {
  sites: number;
  literals: number;
  secrets: number;
  plain: number;
  /** Entries already in the file, kept as the owner left them. */
  kept: number;
  added: number;
  /** In the file but no longer a literal anywhere; dropped from the output. */
  removed: number;
  /** Kept entries whose owner-set class differs from what the rules say. */
  overridden: number;
}

export interface ClassificationResult {
  manifest: ClassificationManifest;
  report: ClassificationReport;
}

/**
 * One class per (site, key): a key with several scoped literal rows is a
 * secret if any of them is. An existing entry always wins over the rules.
 */
export function buildClassification(
  sites: readonly ClassifiableSite[],
  literals: readonly ClassifiableLiteral[],
  existing: ClassificationManifest | null,
): ClassificationResult {
  const siteByTarget = new Map(sites.map((site) => [site.targetId, site]));
  const ruled = new Map<string, Map<string, SettingClass>>();
  for (const literal of literals) {
    const site = siteByTarget.get(literal.targetId);
    if (!site) continue;
    const id = `${site.group}\u0000${site.site}`;
    const keys = ruled.get(id) ?? new Map<string, SettingClass>();
    const next = classifyLiteral(literal.key, literal.value).class;
    keys.set(
      literal.key,
      keys.get(literal.key) === "secret" || next === "secret"
        ? "secret"
        : "plain",
    );
    ruled.set(id, keys);
  }

  const groups: ClassificationManifest["groups"] = {};
  const report: ClassificationReport = {
    sites: 0,
    literals: literals.length,
    secrets: 0,
    plain: 0,
    kept: 0,
    added: 0,
    removed: 0,
    overridden: 0,
  };
  const live = new Set<string>();
  const ordered = [...sites].sort(
    (a, b) => a.group.localeCompare(b.group) || a.site.localeCompare(b.site),
  );
  for (const site of ordered) {
    const keys = ruled.get(`${site.group}\u0000${site.site}`);
    if (!keys) continue;
    report.sites += 1;
    const entries: Record<string, SettingClass> = {};
    const previous = existing?.groups[site.group]?.[site.site] ?? {};
    for (const key of [...keys.keys()].sort()) {
      const rule = keys.get(key) ?? "plain";
      const prior = previous[key];
      live.add(`${site.group}/${site.site}/${key}`);
      const chosen = prior ?? rule;
      entries[key] = chosen;
      if (prior === undefined) report.added += 1;
      else {
        report.kept += 1;
        if (prior !== rule) report.overridden += 1;
      }
      if (chosen === "secret") report.secrets += 1;
      else report.plain += 1;
    }
    const bySite = groups[site.group] ?? {};
    bySite[site.site] = entries;
    groups[site.group] = bySite;
  }
  for (const [group, bySite] of Object.entries(existing?.groups ?? {})) {
    for (const [site, keys] of Object.entries(bySite)) {
      for (const key of Object.keys(keys)) {
        if (!live.has(`${group}/${site}/${key}`)) report.removed += 1;
      }
    }
  }
  return { manifest: { version: 1, groups }, report };
}

const CLASSIFICATION_HEADER = `# Which literal env var of which site is a vault secret and which a plain
# setting (plan 039 section 4.2). Names and classes only, never values.
# Generated by \`platform-backfill --classify\`; edit a class and the next run
# keeps it. The vault import follows this file exactly.
`;

/** Deterministic: sorted keys, JSON-quoted names, so a diff shows only real edits. */
export function renderClassificationYaml(
  manifest: ClassificationManifest,
): string {
  const groups = Object.keys(manifest.groups).sort();
  const lines = [CLASSIFICATION_HEADER, "version: 1"];
  if (groups.length === 0) lines.push("groups: {}");
  else lines.push("groups:");
  for (const group of groups) {
    lines.push(`  ${group}:`);
    const bySite = manifest.groups[group] ?? {};
    for (const site of Object.keys(bySite).sort()) {
      lines.push(`    ${site}:`);
      const keys = bySite[site] ?? {};
      for (const key of Object.keys(keys).sort()) {
        lines.push(`      ${JSON.stringify(key)}: ${keys[key]}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}
