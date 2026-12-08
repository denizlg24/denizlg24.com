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

export interface EnvRowIssues {
  name?: string;
  value?: string;
}

/**
 * Per-row problems by `key`. Blank rows have none. A name is required once a
 * value is typed, must be a POSIX variable name and must not repeat; a value
 * that starts like a reference must parse as one.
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
    if (value) found.value = value;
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
