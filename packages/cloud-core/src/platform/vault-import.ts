import { createHmac, randomBytes } from "node:crypto";

import type { PlatformCaller, SettingClass } from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import type { Database } from "../db";
import { kvVaults } from "../db/platform-schema";
import { NotFoundError } from "../errors";
import { sha256Hex } from "./platform-env";
import {
  readSiteSettings,
  type SiteSettings,
  writeSiteSettings,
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
 * with several scoped literal rows on one site is skipped: a setting has one
 * value per key and choosing between scopes is the owner's decision.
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

  const rowCount = new Map<string, number>();
  for (const literal of literals) {
    const id = `${literal.targetId}\u0000${literal.key}`;
    rowCount.set(id, (rowCount.get(id) ?? 0) + 1);
  }
  const byValue = new Map<string, PlannedSecret>();
  const ordered = [...literals].sort(
    (a, b) =>
      a.group.localeCompare(b.group) ||
      a.site.localeCompare(b.site) ||
      a.key.localeCompare(b.key),
  );
  for (const literal of ordered) {
    const label = `${literal.site}/${literal.key}`;
    if ((rowCount.get(`${literal.targetId}\u0000${literal.key}`) ?? 0) > 1) {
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
    if (outcome.status === "created" || outcome.status === "unchanged") {
      usable.add(`${secret.vault}/${secret.name}`);
    }
  }

  const bySite = new Map<string, PlannedSetting[]>();
  for (const setting of plan.settings) {
    if (!usable.has(`${setting.vault}/${setting.secret}`)) continue;
    const list = bySite.get(setting.targetId) ?? [];
    list.push(setting);
    bySite.set(setting.targetId, list);
  }
  for (const [targetId, wanted] of bySite) {
    const first = wanted[0];
    if (!first) continue;
    const current = await readSiteSettings(db, targetId);
    const next: SiteSettings = { ...current };
    for (const setting of wanted) {
      next[setting.key] = {
        kind: "vault",
        vault: setting.vault,
        secret: setting.secret,
      };
    }
    if (JSON.stringify(sortKeys(next)) === JSON.stringify(sortKeys(current))) {
      report.settingsUnchanged += 1;
      continue;
    }
    if (!options.execute) {
      report.settingsWritten += 1;
      continue;
    }
    try {
      await writeSiteSettings(db, targetId, next, options.caller);
      report.settingsWritten += 1;
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      report.settingsBlocked.push(first.site);
    }
  }
  return report;
}

function sortKeys(settings: SiteSettings): [string, SiteSettings[string]][] {
  return Object.entries(settings).sort(([a], [b]) => a.localeCompare(b));
}
