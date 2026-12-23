import { createHmac, randomBytes } from "node:crypto";

import {
  formatSettingValue,
  type PlatformCaller,
  type SettingClass,
  type SettingValue,
} from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import type { Database } from "../db";
import { kvVaults } from "../db/platform-schema";
import { deployTargets } from "../db/schema";
import { NotFoundError } from "../errors";
import type { PlannedReference } from "./binding-import";
import { sha256Hex } from "./platform-env";
import {
  lockSiteSettings,
  SITE_SETTINGS_NAME,
  type SiteSettings,
  settingsDocuments,
  writeLockedSettings,
} from "./settings";
import {
  putVault,
  readSecretValue,
  setSecret,
  type VaultContext,
} from "./vault";

export type ImportSource =
  | "env-literal"
  | "resource-password"
  | "s3-secret"
  | "meili-key";

/** A literal env var, already classified by the reviewed manifest. */
export interface EnvLiteralInput {
  targetId: string;
  group: string;
  site: string;
  key: string;
  value: string;
  class: SettingClass;
  /** The settings document the row's scope belongs in; `default` when absent. */
  document?: string;
}

/** A credential whose secret name is fixed by what it belongs to. */
export interface FixedSecretInput {
  group: string;
  name: string;
  value: string;
  source: Exclude<ImportSource, "env-literal">;
  managedBy: string | null;
  label: string;
}

export interface PlannedSecret {
  group: string;
  vault: string;
  name: string;
  /** Held in memory for the write and the round-trip check; never logged. */
  value: string;
  sha256: string;
  class: SettingClass | null;
  source: ImportSource;
  managedBy: string | null;
  /** Where it came from, as `site/KEY` or a credential label; never a value. */
  labels: string[];
}

export interface PlannedSetting {
  targetId: string;
  group: string;
  site: string;
  key: string;
  vault: string;
  secret: string;
  /** Absent means `default`. */
  document?: string;
}

export interface SkippedImport {
  label: string;
  reason: string;
}

export interface ImportPlan {
  secrets: PlannedSecret[];
  settings: PlannedSetting[];
  skipped: SkippedImport[];
  /** Literals folded into an earlier secret of the same group. */
  collapsed: number;
  /** Values present in more than one group; reported, never merged. */
  crossGroupDuplicates: number;
}

export function vaultNameFor(group: string): string {
  return `${group}-kv`;
}

const SECRET_NAME_MAX = 127;

function slug(text: string): string {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (cleaned === "" ? "value" : cleaned).slice(0, SECRET_NAME_MAX);
}

function withSuffix(base: string, suffix: string): string {
  const room = SECRET_NAME_MAX - suffix.length;
  return `${base.slice(0, room)}${suffix}`;
}

/**
 * Names and collapses the imports. Equal values inside a group (and class)
 * become one secret, found by an HMAC under a key that exists only for this
 * call, so the plaintext is never compared across the wire or stored. A key
 * with several literal rows goes into one document per scope, and is skipped
 * only when two of them claim the same document.
 */
export function planVaultImport(
  literals: readonly EnvLiteralInput[],
  fixed: readonly FixedSecretInput[],
  hmacKey: Buffer = randomBytes(32),
): ImportPlan {
  const mac = (value: string) =>
    createHmac("sha256", hmacKey).update(value).digest("hex");
  const plan: ImportPlan = {
    secrets: [],
    settings: [],
    skipped: [],
    collapsed: 0,
    crossGroupDuplicates: 0,
  };
  const namesByGroup = new Map<string, Set<string>>();
  const namesOf = (group: string) => {
    const names = namesByGroup.get(group) ?? new Set<string>();
    namesByGroup.set(group, names);
    return names;
  };

  for (const input of [...fixed].sort((a, b) =>
    `${a.group}/${a.name}`.localeCompare(`${b.group}/${b.name}`),
  )) {
    if (namesOf(input.group).has(input.name)) {
      plan.skipped.push({
        label: input.label,
        reason: "duplicate secret name",
      });
      continue;
    }
    namesOf(input.group).add(input.name);
    plan.secrets.push({
      group: input.group,
      vault: vaultNameFor(input.group),
      name: input.name,
      value: input.value,
      sha256: sha256Hex(input.value),
      class: null,
      source: input.source,
      managedBy: input.managedBy,
      labels: [input.label],
    });
  }

  const keyOf = (literal: EnvLiteralInput) =>
    `${literal.targetId}\u0000${literal.key}`;
  const documentOf = (literal: EnvLiteralInput) =>
    literal.document ?? SITE_SETTINGS_NAME;
  const rowCount = new Map<string, number>();
  const claims = new Map<string, number>();
  for (const literal of literals) {
    const id = keyOf(literal);
    rowCount.set(id, (rowCount.get(id) ?? 0) + 1);
    const claim = `${id}\u0000${documentOf(literal)}`;
    claims.set(claim, (claims.get(claim) ?? 0) + 1);
  }
  // Secret names are handed out in order. Keys with a single row go first so
  // that each keeps the name an earlier run, which imported only those, gave it.
  const scoped = (literal: EnvLiteralInput) =>
    (rowCount.get(keyOf(literal)) ?? 0) > 1 ? 1 : 0;
  const byValue = new Map<string, PlannedSecret>();
  const ordered = [...literals].sort(
    (a, b) =>
      scoped(a) - scoped(b) ||
      a.group.localeCompare(b.group) ||
      a.site.localeCompare(b.site) ||
      a.key.localeCompare(b.key) ||
      documentOf(a).localeCompare(documentOf(b)),
  );
  for (const literal of ordered) {
    const label = `${literal.site}/${literal.key}`;
    const document = documentOf(literal);
    if ((claims.get(`${keyOf(literal)}\u0000${document}`) ?? 0) > 1) {
      plan.skipped.push({ label, reason: "several scoped rows for one key" });
      continue;
    }
    const identity = `${literal.group}\u0000${literal.class}\u0000${mac(literal.value)}`;
    let secret = byValue.get(identity);
    if (secret) {
      secret.labels.push(label);
      plan.collapsed += 1;
    } else {
      const names = namesOf(literal.group);
      const base = slug(literal.key);
      let name = base;
      if (names.has(name)) name = withSuffix(slug(literal.site), `-${base}`);
      for (let n = 2; names.has(name); n += 1) {
        name = withSuffix(`${slug(literal.site)}-${base}`, `-${n}`);
      }
      names.add(name);
      secret = {
        group: literal.group,
        vault: vaultNameFor(literal.group),
        name,
        value: literal.value,
        sha256: sha256Hex(literal.value),
        class: literal.class,
        source: "env-literal",
        managedBy: null,
        labels: [label],
      };
      byValue.set(identity, secret);
      plan.secrets.push(secret);
    }
    plan.settings.push({
      targetId: literal.targetId,
      group: literal.group,
      site: literal.site,
      key: literal.key,
      vault: secret.vault,
      secret: secret.name,
      ...(document === SITE_SETTINGS_NAME ? {} : { document }),
    });
  }

  const groupsByValue = new Map<string, Set<string>>();
  for (const secret of plan.secrets) {
    const groups = groupsByValue.get(mac(secret.value)) ?? new Set<string>();
    groups.add(secret.group);
    groupsByValue.set(mac(secret.value), groups);
  }
  plan.crossGroupDuplicates = [...groupsByValue.values()].filter(
    (groups) => groups.size > 1,
  ).length;
  return plan;
}

export type SecretImportStatus =
  | "created"
  | "unchanged"
  | "would-create"
  | "conflict";

export interface SecretImportOutcome {
  group: string;
  vault: string;
  name: string;
  source: ImportSource;
  status: SecretImportStatus;
  /** Set when a vault round trip ran and the SHA-256 matched the original. */
  verified: boolean;
}

export interface ImportReport {
  outcomes: SecretImportOutcome[];
  vaultsCreated: string[];
  vaultsMissing: string[];
  /** Secrets whose vault round trip did not match; the run fails on any. */
  mismatches: string[];
  settingsWritten: number;
  settingsUnchanged: number;
  settingsBlocked: string[];
  /** Every key set in or removed from a document, or that would be. */
  settingsChanges: SettingChange[];
  /** Sites already resolving from the platform; nothing of theirs is written. */
  settingsRefused: string[];
  /** Keys left in `default` because it holds something the import did not. */
  settingsKept: SkippedImport[];
}

export interface SettingChange {
  site: string;
  document: string;
  key: string;
  action: "set" | "remove";
}

async function vaultExists(db: Database, name: string): Promise<boolean> {
  const [row] = await db
    .select({ id: kvVaults.id })
    .from(kvVaults)
    .where(eq(kvVaults.name, name))
    .limit(1);
  return row !== undefined;
}

async function peek(
  context: VaultContext,
  vault: string,
  name: string,
): Promise<string | null> {
  try {
    return await readSecretValue(context, vault, name);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

export interface ApplyImportOptions {
  execute: boolean;
  caller: PlatformCaller;
  /** Database bindings turned into settings by `planBindingImport`. */
  references?: readonly PlannedReference[];
  /** Sites that get a `default` document even with nothing to put in it. */
  sites?: readonly { targetId: string; site: string }[];
}

/**
 * Writes the plan. Legacy ciphertext is never touched. An existing secret
 * whose value differs from the legacy one is a conflict and is left alone, as
 * is every setting that would point at it. After a write the value is read
 * back through the vault and its SHA-256 compared with the legacy plaintext.
 */
export async function applyVaultImport(
  context: VaultContext,
  plan: ImportPlan,
  options: ApplyImportOptions,
): Promise<ImportReport> {
  const { db } = context;
  const report: ImportReport = {
    outcomes: [],
    vaultsCreated: [],
    vaultsMissing: [],
    mismatches: [],
    settingsWritten: 0,
    settingsUnchanged: 0,
    settingsBlocked: [],
    settingsChanges: [],
    settingsRefused: [],
    settingsKept: [],
  };

  const vaults = new Map<string, string>();
  for (const secret of plan.secrets) vaults.set(secret.vault, secret.group);
  const present = new Set<string>();
  for (const [vault, group] of [...vaults].sort()) {
    if (await vaultExists(db, vault)) {
      present.add(vault);
    } else if (options.execute) {
      await putVault(context, group, vault, {}, { caller: options.caller });
      present.add(vault);
      report.vaultsCreated.push(vault);
    } else {
      report.vaultsMissing.push(vault);
    }
  }

  const usable = new Set<string>();
  for (const secret of plan.secrets) {
    const outcome: SecretImportOutcome = {
      group: secret.group,
      vault: secret.vault,
      name: secret.name,
      source: secret.source,
      status: "would-create",
      verified: false,
    };
    report.outcomes.push(outcome);
    const existing = present.has(secret.vault)
      ? await peek(context, secret.vault, secret.name)
      : null;
    if (existing !== null) {
      outcome.status =
        sha256Hex(existing) === secret.sha256 ? "unchanged" : "conflict";
      outcome.verified = outcome.status === "unchanged";
    } else if (options.execute) {
      await setSecret(
        context,
        secret.group,
        secret.vault,
        secret.name,
        {
          value: secret.value,
          contentType: null,
          tags:
            secret.class === null
              ? { source: secret.source }
              : {
                  source: secret.source,
                  class: secret.class,
                },
          managedBy: secret.managedBy,
        },
        { caller: options.caller },
      );
      outcome.status = "created";
      const readBack = await peek(context, secret.vault, secret.name);
      outcome.verified =
        readBack !== null && sha256Hex(readBack) === secret.sha256;
      if (!outcome.verified) {
        report.mismatches.push(`${secret.vault}/${secret.name}`);
      }
    }
    // A dry run reports the settings a real one would go on to write.
    if (outcome.status !== "conflict") {
      usable.add(`${secret.vault}/${secret.name}`);
    }
  }

  const sites = new Map<string, SiteImport>();
  const siteImport = (targetId: string, site: string) => {
    const found = sites.get(targetId) ?? {
      site,
      values: new Map<string, SiteSettings>(),
      planned: new Map<string, Set<string>>(),
    };
    sites.set(targetId, found);
    return found;
  };
  const place = (
    entry: SiteImport,
    key: string,
    document: string,
    value: SettingValue | null,
  ) => {
    const documents = entry.planned.get(key) ?? new Set<string>();
    documents.add(document);
    entry.planned.set(key, documents);
    if (value === null) return;
    entry.values.set(document, {
      ...entry.values.get(document),
      [key]: value,
    });
  };
  for (const setting of plan.settings) {
    place(
      siteImport(setting.targetId, setting.site),
      setting.key,
      setting.document ?? SITE_SETTINGS_NAME,
      usable.has(`${setting.vault}/${setting.secret}`)
        ? { kind: "vault", vault: setting.vault, secret: setting.secret }
        : null,
    );
  }
  for (const reference of options.references ?? []) {
    place(
      siteImport(reference.targetId, reference.site),
      reference.key,
      reference.document,
      reference.value,
    );
  }
  for (const site of options.sites ?? []) siteImport(site.targetId, site.site);

  for (const [targetId, entry] of sites) {
    await applySiteImport(db, targetId, entry, options, report);
  }
  return report;
}

interface SiteImport {
  site: string;
  /** Document to the keys that can be written there. */
  values: Map<string, SiteSettings>;
  /** Key to every document it belongs in, writable or not. */
  planned: Map<string, Set<string>>;
}

/**
 * Writes one site's documents under its lock, so a key moving out of `default`
 * is never in neither place, and a switch to the platform cannot slip between.
 */
async function applySiteImport(
  db: Database,
  targetId: string,
  entry: SiteImport,
  options: ApplyImportOptions,
  report: ImportReport,
): Promise<void> {
  await db.transaction(async (tx) => {
    const site = await lockSiteSettings(tx, targetId);
    if (!site) {
      if (entry.values.size > 0) report.settingsBlocked.push(entry.site);
      return;
    }
    // Read under the lock, which a switch takes too.
    const [locked] = await tx
      .select({ settingsSource: deployTargets.settingsSource })
      .from(deployTargets)
      .where(eq(deployTargets.id, targetId));
    if (locked?.settingsSource !== "legacy") {
      report.settingsRefused.push(entry.site);
      return;
    }

    const current = new Map(
      (await settingsDocuments(tx, site.id)).map((document) => [
        document.name,
        document.values,
      ]),
    );
    const next = new Map<string, SiteSettings>();
    const edit = (document: string) => {
      const values = next.get(document) ?? { ...current.get(document) };
      next.set(document, values);
      return values;
    };
    const changes: SettingChange[] = [];
    edit(SITE_SETTINGS_NAME);
    for (const [document, values] of entry.values) {
      const target = edit(document);
      for (const [key, value] of Object.entries(values)) {
        if (sameValue(target[key], value)) continue;
        target[key] = value;
        changes.push({ site: entry.site, document, key, action: "set" });
      }
    }

    // An earlier run wrote every literal to `default`; take back the ones
    // whose rows do not serve every slot, once they are where they belong.
    const shared = edit(SITE_SETTINGS_NAME);
    for (const [key, documents] of entry.planned) {
      const held = shared[key];
      if (documents.has(SITE_SETTINGS_NAME) || held === undefined) continue;
      const moved = [...documents].map(
        (document) => entry.values.get(document)?.[key],
      );
      if (
        moved.every((value) => value !== undefined) &&
        moved.some((value) => sameValue(held, value))
      ) {
        delete shared[key];
        changes.push({
          site: entry.site,
          document: SITE_SETTINGS_NAME,
          key,
          action: "remove",
        });
      } else {
        report.settingsKept.push({
          label: `${entry.site}/${key}`,
          reason: "default holds a value the import does not move",
        });
      }
    }

    const writes = [...next].filter(([document, values]) => {
      const before = current.get(document);
      return (
        before === undefined ||
        JSON.stringify(sortKeys(before)) !== JSON.stringify(sortKeys(values))
      );
    });
    report.settingsChanges.push(...changes);
    if (writes.length === 0) {
      report.settingsUnchanged += 1;
      return;
    }
    report.settingsWritten += 1;
    if (!options.execute) return;
    for (const [document, values] of writes) {
      await writeLockedSettings(
        tx,
        site,
        targetId,
        values,
        options.caller,
        document,
      );
    }
  });
}

function sameValue(
  a: SettingValue | undefined,
  b: SettingValue | undefined,
): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    formatSettingValue(a) === formatSettingValue(b) &&
    a.kind === b.kind
  );
}

function sortKeys(settings: SiteSettings): [string, SiteSettings[string]][] {
  return Object.entries(settings).sort(([a], [b]) => a.localeCompare(b));
}
