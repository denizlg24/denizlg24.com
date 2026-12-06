import {
  formatResourceId,
  formatSettingValue,
  parseSettingValue,
  type SettingReference,
  type SettingValue,
  settingReferences,
  settingValueSchema,
} from "@repo/schemas/platform";
import { zodMessage } from "./validate";

/** POSIX environment variable names: a letter or `_`, then letters, digits, `_`. */
export const SETTING_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type SettingKind = SettingValue["kind"];

/** One row of the settings editor: what it was (`original`) and what it is now. */
export interface SettingRow {
  /** Stable across renames; the original name, or a generated key for new rows. */
  key: string;
  /** The saved name, null for a row added in this session. */
  original: string | null;
  name: string;
  /** The value as typed: `@vault(kv/x)`, `${@resource(db).host}`, or plain text. */
  raw: string;
  removed: boolean;
}

export function rowsFromValues(
  values: Readonly<Record<string, SettingValue>>,
): SettingRow[] {
  return Object.entries(values)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => ({
      key: name,
      original: name,
      name,
      raw: formatSettingValue(value),
      removed: false,
    }));
}

/**
 * A message for an invalid name, null when valid. `rows` are every row in the
 * editor; the row being edited (`key`) and removed rows never count as
 * duplicates.
 */
export function validateSettingName(
  name: string,
  rows: readonly SettingRow[],
  key: string,
): string | null {
  if (name === "") return "Required";
  if (!SETTING_NAME_PATTERN.test(name)) return "Letters, digits and _";
  const duplicate = rows.some(
    (row) => row.key !== key && !row.removed && row.name === name,
  );
  return duplicate ? "Already set" : null;
}

const REFERENCE_PREFIX = /^@(vault|resource)\(/;

/**
 * A message for a value that would not save as meant: text that starts like a
 * reference but parses as plain (the API would store it verbatim), or a value
 * the setting schema refuses.
 */
export function validateSettingValue(raw: string): string | null {
  const value = parseSettingValue(raw);
  if (value.kind === "plain" && REFERENCE_PREFIX.test(raw)) {
    return raw.startsWith("@vault(")
      ? "Expected @vault(vault/secret)"
      : "Expected @resource(name).property";
  }
  return zodMessage(settingValueSchema, value);
}

/** The settings the rows describe, removed rows left out. */
export function valuesFromRows(
  rows: readonly SettingRow[],
): Record<string, SettingValue> {
  const values: Record<string, SettingValue> = {};
  for (const row of [...rows].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!row.removed) values[row.name] = parseSettingValue(row.raw);
  }
  return values;
}

export interface SettingChange {
  kind: "add" | "change" | "remove";
  name: string;
  before: string | null;
  after: string | null;
}

/**
 * What saving would do, by name and sorted by it. A rename is a remove of the
 * old name and an add of the new one, which is what the API sees.
 */
export function settingChanges(
  saved: Readonly<Record<string, SettingValue>>,
  rows: readonly SettingRow[],
): SettingChange[] {
  const next = valuesFromRows(rows);
  const names = [...new Set([...Object.keys(saved), ...Object.keys(next)])];
  return names
    .sort((a, b) => a.localeCompare(b))
    .flatMap((name): SettingChange[] => {
      const before = saved[name];
      const after = next[name];
      const beforeText = before ? formatSettingValue(before) : null;
      const afterText = after ? formatSettingValue(after) : null;
      if (beforeText === afterText) return [];
      const kind =
        beforeText === null ? "add" : afterText === null ? "remove" : "change";
      return [{ kind, name, before: beforeText, after: afterText }];
    });
}

export interface ReferenceTargets {
  /** Every live vault secret, by vault name: vault names are unique estate-wide. */
  secrets: readonly { vault: string; secret: string; id: string }[];
  /** Data resources `@resource(...)` may name; only the site's own group counts. */
  resources: readonly { name: string; group: string; id: string }[];
}

export interface ReferenceResolution {
  reference: SettingReference;
  /** The text of the reference as written. */
  label: string;
  /** The resource id it reads, null when nothing by that name exists. */
  targetId: string | null;
}

/**
 * Each reference in a setting value and what it resolves to. `group` is the
 * site's group: `@resource(name)` reads a data resource beside the site.
 */
export function resolveReferences(
  value: SettingValue,
  group: string,
  targets: ReferenceTargets,
): ReferenceResolution[] {
  return settingReferences(value).map((reference) => {
    if (reference.kind === "vault") {
      const secret = targets.secrets.find(
        (entry) =>
          entry.vault === reference.vault && entry.secret === reference.secret,
      );
      return {
        reference,
        label: `${reference.vault}/${reference.secret}`,
        targetId: secret?.id ?? null,
      };
    }
    const resource = targets.resources.find(
      (entry) => entry.group === group && entry.name === reference.resource,
    );
    return {
      reference,
      label: `${reference.resource}.${reference.property}`,
      targetId: resource?.id ?? null,
    };
  });
}

/**
 * Which settings read `targetId`, as reference paths:
 * `settings.MONGO_URL` for a vault secret, `settings.DB_URL → connectionString`
 * for a data resource. `group` is the group of the site owning the settings.
 */
export function settingPathsTo(
  values: Readonly<Record<string, SettingValue>>,
  group: string,
  targetId: string,
  targets: ReferenceTargets,
): string[] {
  return Object.entries(values)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([name, value]) =>
      resolveReferences(value, group, targets)
        .filter((resolution) => resolution.targetId === targetId)
        .map((resolution) =>
          resolution.reference.kind === "resource"
            ? `settings.${name} → ${resolution.reference.property}`
            : `settings.${name}`,
        ),
    )
    .filter((path, index, all) => all.indexOf(path) === index);
}

/** The settings child id of a site: one `default` document per site. */
export function siteSettingsId(siteId: {
  group: string;
  names: readonly string[];
}): string {
  return formatResourceId({
    group: siteId.group,
    type: "Deniz.Web/sites/settings",
    names: [siteId.names[0] ?? "", "default"],
  });
}
