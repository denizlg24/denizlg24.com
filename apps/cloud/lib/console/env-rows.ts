import { parseDotenv } from "@repo/schemas/cloud";
import { parseSettingValue, type SettingValue } from "@repo/schemas/platform";
import { SETTING_NAME_PATTERN, validateSettingValue } from "./settings-model";

/** One environment row of the import form. `key` is stable across edits. */
export interface EnvRow {
  key: string;
  name: string;
  /** As typed: plain text, `@vault(kv/x)`, `@resource(db).host`, or a template. */
  raw: string;
}

export function isBlankRow(row: EnvRow): boolean {
  return row.name.trim() === "" && row.raw === "";
}

/**
 * Whether text pasted into a name field is a `.env` block (at least one
 * `NAME=value` statement) rather than a name. Values legitimately contain `=`,
 * so value fields never ask.
 */
export function isDotenvPaste(text: string): boolean {
  if (!text.includes("=")) return false;
  return parseDotenv(text).entries.length > 0;
}

export interface DotenvMerge {
  rows: EnvRow[];
  /** Names that became new rows, in paste order. */
  added: string[];
  /** Names whose existing row took the pasted value, in paste order. */
  updated: string[];
  /** Assignments with a name that is not a POSIX variable name. */
  invalid: { name: string; line: number }[];
  /** 1-indexed lines that were neither a comment nor an assignment. */
  skippedLines: number[];
}

/**
 * Folds a pasted `.env` block into the rows. A name that already has a row
 * takes the pasted value in place; new names append in paste order; blank
 * rows are dropped (the empty row the paste landed in included). When a name
 * repeats in the paste, its last value wins. `newKey` mints the `key` of each
 * added row and must not repeat a key in `rows`.
 */
export function mergeDotenvPaste(
  rows: readonly EnvRow[],
  text: string,
  newKey: (name: string, index: number) => string,
): DotenvMerge {
  const parsed = parseDotenv(text);
  const invalid = parsed.invalidKeys.map((entry) => ({
    name: entry.key,
    line: entry.line,
  }));
  const latest = new Map<string, string>();
  for (const entry of parsed.entries) {
    if (!SETTING_NAME_PATTERN.test(entry.key)) {
      invalid.push({ name: entry.key, line: entry.line });
      continue;
    }
    latest.delete(entry.key);
    latest.set(entry.key, entry.value);
  }

  const next = rows
    .filter((row) => !isBlankRow(row))
    .map((row) => ({ ...row }));
  const added: string[] = [];
  const updated: string[] = [];
  let index = 0;
  for (const [name, value] of latest) {
    const existing = next.find((row) => row.name === name);
    if (existing) {
      existing.raw = value;
      updated.push(name);
    } else {
      next.push({ key: newKey(name, index), name, raw: value });
      index += 1;
      added.push(name);
    }
  }
  return {
    rows: next,
    added,
    updated,
    invalid: invalid.sort((a, b) => a.line - b.line),
    skippedLines: parsed.skippedLines,
  };
}

/**
 * What B1 can resolve when a site is created: plain values and `@vault(...)`.
 * `@resource(...)` and templates are refused (400 SETTING_UNRESOLVABLE).
 */
export const CREATE_ONLY_VAULT = "Only plain values and @vault(…) on create";

export interface EnvRowIssues {
  name?: string;
  value?: string;
}

/**
 * Per-row problems by `key`. Blank rows have none. A name is required once a
 * value is typed, must be a POSIX variable name and must not repeat; a value
 * that starts like a reference must parse as one, and must not be a
 * `@resource(...)` reference or a template, which a create refuses.
 */
export function envRowIssues(
  rows: readonly EnvRow[],
): Record<string, EnvRowIssues> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (isBlankRow(row)) continue;
    counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  }
  const issues: Record<string, EnvRowIssues> = {};
  for (const row of rows) {
    if (isBlankRow(row)) continue;
    const found: EnvRowIssues = {};
    if (row.name === "") found.name = "Required";
    else if (!SETTING_NAME_PATTERN.test(row.name)) {
      found.name = "Letters, digits and _";
    } else if ((counts.get(row.name) ?? 0) > 1) found.name = "Repeated";
    const value = validateSettingValue(row.raw);
    const kind = parseSettingValue(row.raw).kind;
    if (value) found.value = value;
    else if (kind === "resource" || kind === "template") {
      found.value = CREATE_ONLY_VAULT;
    }
    if (found.name || found.value) issues[row.key] = found;
  }
  return issues;
}

/** The settings document the rows describe; blank rows are left out. */
export function envValues(
  rows: readonly EnvRow[],
): Record<string, SettingValue> {
  const values: Record<string, SettingValue> = {};
  for (const row of rows) {
    if (!isBlankRow(row)) values[row.name] = parseSettingValue(row.raw);
  }
  return values;
}

/** A vault secret's name as an environment variable: `jwt-secret` → `JWT_SECRET`. */
export function envNameFor(secret: string): string {
  const name = secret.toUpperCase().replace(/[^A-Z0-9_]+/g, "_");
  return /^[A-Z_]/.test(name) ? name : `_${name}`;
}

export interface VaultSecretRef {
  vault: string;
  secret: string;
  /** The resource that owns the secret (a database's credential), if any. */
  managedBy: string | null;
}

export interface VaultSuggestion extends VaultSecretRef {
  name: string;
  raw: string;
}

/**
 * One-click rows for secrets not yet referenced by any row: each becomes
 * `envNameFor(secret)` = `@vault(vault/secret)`. Secrets managed by a
 * resource come first, then by vault and secret name.
 */
export function vaultSuggestions(
  secrets: readonly VaultSecretRef[],
  rows: readonly EnvRow[],
): VaultSuggestion[] {
  const used = new Set(rows.map((row) => row.raw.trim()));
  return secrets
    .map((entry) => ({
      ...entry,
      name: envNameFor(entry.secret),
      raw: `@vault(${entry.vault}/${entry.secret})`,
    }))
    .filter((entry) => !used.has(entry.raw))
    .sort(
      (a, b) =>
        Number(b.managedBy !== null) - Number(a.managedBy !== null) ||
        a.vault.localeCompare(b.vault) ||
        a.secret.localeCompare(b.secret),
    );
}

/** Adds a suggestion as a row, or points an existing row of that name at it. */
export function applySuggestion(
  rows: readonly EnvRow[],
  suggestion: VaultSuggestion,
  key: string,
): EnvRow[] {
  const kept = rows.filter((row) => !isBlankRow(row));
  if (kept.some((row) => row.name === suggestion.name)) {
    return kept.map((row) =>
      row.name === suggestion.name ? { ...row, raw: suggestion.raw } : row,
    );
  }
  return [...kept, { key, name: suggestion.name, raw: suggestion.raw }];
}
