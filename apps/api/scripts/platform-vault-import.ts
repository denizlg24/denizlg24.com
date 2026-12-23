import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  createDb,
  databaseCredentials,
  decryptS3Secret,
  deployEnvironments,
  deployEnvVars,
  deployTargets,
  requiredEnv,
  resources,
  s3Credentials,
} from "@repo/cloud-core";
import { decryptDeployEnvValue } from "@repo/cloud-core/deploy";
import {
  applyVaultImport,
  DEFAULT_KMS_DIRECTORY,
  type EnvLiteralInput,
  type FixedSecretInput,
  loadRootKeyRing,
  planBindingImport,
  planDesiredRegistry,
  planVaultImport,
  readExistingRegistry,
  readLegacySnapshot,
  settingsDocumentFor,
} from "@repo/cloud-core/platform";
import {
  classificationManifestSchema,
  formatResourceId,
  groupsManifestSchema,
  resourceTypeSchema,
} from "@repo/schemas/platform";
import { and, eq, isNull } from "drizzle-orm";

import { runScript, ScriptError } from "./lib/runner";

/**
 * Plan 039 P3: decrypt each legacy credential and literal with its old key and
 * encrypt it into the owning group's vault, then point the site's settings at
 * it. A row's scope picks the document (`default`, `production`, `preview` or
 * the environment), and `database.*` bindings become `@resource` references.
 * Re-running moves keys an earlier run put in `default`. A site already on the
 * platform source is left alone.
 *
 *   platform-vault-import [--manifest groups.yaml] [--classification file]   dry run
 *   platform-vault-import ... --execute                                      write
 *
 * Needs DEPLOY_ENV_ENCRYPTION_KEY, S3_CREDENTIAL_ENCRYPTION_KEY and
 * DATABASE_CREDENTIAL_ENCRYPTION_KEY (or TOTP_ENCRYPTION_KEY) to read the old
 * ciphertext, and a KMS root key under PLATFORM_KMS_DIR (default
 * /etc/deniz-kms) for --execute. The backfill must have run first.
 *
 * Idempotent: a secret already in the vault with the same SHA-256 is left
 * alone, and one with a different value is reported as a conflict and not
 * overwritten. Legacy tables are only read. Prints counts, key names and secret
 * names, never values. After writing, every secret is read back through the vault and
 * compared by SHA-256; any mismatch fails the run.
 */

const REPO_ROOT = resolve(import.meta.dir, "../../..");

function argValue(flag: string): string | undefined {
  const argv = process.argv.slice(2);
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new ScriptError(`${flag} requires a value`);
  }
  return value;
}

async function readYaml(path: string): Promise<unknown> {
  const absolute = resolve(REPO_ROOT, path);
  if (!existsSync(absolute)) throw new ScriptError(`File not found: ${path}`);
  return Bun.YAML.parse(await readFile(absolute, "utf8"));
}

await runScript("platform-vault-import", async (flags, log) => {
  const groups = groupsManifestSchema.safeParse(
    await readYaml(argValue("--manifest") ?? "infra/platform/groups.yaml"),
  );
  if (!groups.success) {
    throw new ScriptError(`Invalid groups manifest: ${groups.error.message}`);
  }
  const classification = classificationManifestSchema.safeParse(
    await readYaml(
      argValue("--classification") ??
        "infra/platform/settings-classification.yaml",
    ),
  );
  if (!classification.success) {
    throw new ScriptError(
      `Invalid classification: ${classification.error.message}`,
    );
  }

  const envKey = requiredEnv("DEPLOY_ENV_ENCRYPTION_KEY");
  const s3Key = requiredEnv("S3_CREDENTIAL_ENCRYPTION_KEY");
  const databaseKey =
    process.env.DATABASE_CREDENTIAL_ENCRYPTION_KEY ||
    process.env.TOTP_ENCRYPTION_KEY;
  if (!databaseKey) {
    throw new ScriptError(
      "DATABASE_CREDENTIAL_ENCRYPTION_KEY or TOTP_ENCRYPTION_KEY is required",
    );
  }
  const kms = loadRootKeyRing(
    process.env.PLATFORM_KMS_DIR ?? DEFAULT_KMS_DIRECTORY,
  );

  const db = createDb(requiredEnv("DATABASE_URL"), { max: 2 });
  try {
    const { desired } = planDesiredRegistry(
      await readLegacySnapshot(db),
      groups.data,
    );
    const sites = desired.resources
      .filter((resource) => resource.type === "Deniz.Web/sites")
      .map((resource) => ({
        targetId: resource.backingId,
        group: resource.group,
        site: resource.name,
      }));
    const siteByTarget = new Map(sites.map((site) => [site.targetId, site]));

    const unclassified: string[] = [];
    const literals: EnvLiteralInput[] = [];
    const rows = await db
      .select()
      .from(deployEnvVars)
      .where(eq(deployEnvVars.source, "literal"));
    const environmentNames = new Map(
      (
        await db
          .select({ id: deployEnvironments.id, name: deployEnvironments.name })
          .from(deployEnvironments)
      ).map((row) => [row.id, row.name]),
    );
    const unscoped: string[] = [];
    for (const row of rows) {
      const site = siteByTarget.get(row.targetId);
      if (!site) continue;
      const settingClass =
        classification.data.groups[site.group]?.[site.site]?.[row.key];
      if (settingClass === undefined) {
        unclassified.push(`${site.site}/${row.key}`);
        continue;
      }
      const document = settingsDocumentFor(row, environmentNames);
      if (document === null) {
        unscoped.push(`${site.site}/${row.key}`);
        continue;
      }
      literals.push({
        document,
        targetId: row.targetId,
        group: site.group,
        site: site.site,
        key: row.key,
        value: decryptDeployEnvValue(row, envKey),
        class: settingClass,
      });
    }

    const registry = await readExistingRegistry(db);
    const groupNames = new Map(registry.groups.map((g) => [g.id, g.name]));
    const registered = new Map(
      registry.resources.flatMap((row) =>
        row.backingType === "resource" && row.backingId !== null
          ? [[row.backingId, row] as const]
          : [],
      ),
    );

    const fixed: FixedSecretInput[] = [];
    const unplaced: string[] = [];
    const resourceRows = await db
      .select()
      .from(resources)
      .where(isNull(resources.deletedAt));
    for (const row of resourceRows) {
      const entry = registered.get(row.id);
      const group = entry ? groupNames.get(entry.groupId) : undefined;
      if (!entry || group === undefined) {
        if (row.kind !== "s3") unplaced.push(`${row.kind}:${row.name}`);
        continue;
      }
      const id = formatResourceId({
        group,
        type: resourceTypeSchema.parse(entry.type),
        names: [entry.name],
      });
      if (row.kind === "meilisearch") {
        if (row.meiliApiKey) {
          fixed.push({
            group,
            name: `${entry.name}-key`,
            value: row.meiliApiKey,
            source: "meili-key",
            managedBy: id,
            label: `resource:${entry.name}`,
          });
        }
      } else if (row.kind !== "s3") {
        const credentials = databaseCredentials(row);
        fixed.push({
          group,
          name: `${entry.name}-password`,
          value: decryptS3Secret(
            credentials.encryptedPassword,
            credentials.iv,
            credentials.authTag,
            databaseKey,
          ),
          source: "resource-password",
          managedBy: id,
          label: `resource:${entry.name}`,
        });
      }
    }

    const targets = await db
      .select({ id: deployTargets.id, projectId: deployTargets.projectId })
      .from(deployTargets);
    const groupsByProject = new Map<string, Set<string>>();
    for (const target of targets) {
      const site = siteByTarget.get(target.id);
      if (!site) continue;
      const set = groupsByProject.get(target.projectId) ?? new Set<string>();
      set.add(site.group);
      groupsByProject.set(target.projectId, set);
    }
    const credentialRows = await db
      .select()
      .from(s3Credentials)
      .where(and(isNull(s3Credentials.revokedAt)));
    for (const row of credentialRows) {
      const owners =
        row.projectId === null ? undefined : groupsByProject.get(row.projectId);
      const [group] = owners && owners.size === 1 ? [...owners] : [];
      if (group === undefined) {
        unplaced.push(`s3:${row.accessKeyId}`);
        continue;
      }
      fixed.push({
        group,
        name: `s3-${row.accessKeyId.toLowerCase()}`,
        value: decryptS3Secret(
          row.encryptedSecretAccessKey,
          row.secretIv,
          row.secretAuthTag,
          s3Key,
        ),
        source: "s3-secret",
        managedBy: null,
        label: `s3:${row.accessKeyId}`,
      });
    }

    const imported = sites.flatMap(({ targetId, group, site }) =>
      targetId === null ? [] : [{ targetId, group, site }],
    );
    const bindings = await planBindingImport(db, imported);
    const plan = planVaultImport(literals, fixed);
    const report = await applyVaultImport({ db, kms }, plan, {
      execute: !flags.dryRun,
      caller: "backfill",
      references: bindings.references,
      sites: imported,
    });

    for (const outcome of report.outcomes) {
      await log.event("secret", { ...outcome });
    }
    for (const skipped of plan.skipped)
      await log.event("skipped", { ...skipped });
    for (const label of unclassified)
      await log.event("unclassified", { label });
    for (const label of unplaced) await log.event("unplaced", { label });
    for (const label of unscoped) await log.event("unscoped", { label });
    for (const entry of bindings.unconverted)
      await log.event("unconverted", { ...entry });
    for (const change of report.settingsChanges)
      await log.event("setting", { ...change });
    for (const entry of report.settingsKept)
      await log.event("kept", { ...entry });
    for (const site of report.settingsRefused)
      await log.event("refused", { site });

    const count = (status: string) =>
      report.outcomes.filter((outcome) => outcome.status === status).length;
    const summary = {
      secretsPlanned: plan.secrets.length,
      created: count("created"),
      wouldCreate: count("would-create"),
      unchanged: count("unchanged"),
      conflicts: count("conflict"),
      verified: report.outcomes.filter((outcome) => outcome.verified).length,
      collapsedDuplicates: plan.collapsed,
      crossGroupDuplicates: plan.crossGroupDuplicates,
      skipped: plan.skipped.length,
      unclassified: unclassified.length,
      unplaced: unplaced.length,
      vaultsCreated: report.vaultsCreated.length,
      vaultsMissing: report.vaultsMissing.length,
      settingsWritten: report.settingsWritten,
      settingsUnchanged: report.settingsUnchanged,
      settingsBlocked: report.settingsBlocked,
      settingsRefused: report.settingsRefused,
      settingsKept: report.settingsKept.map((entry) => entry.label),
      referencesPlanned: bindings.references.length,
      unconverted: bindings.unconverted.map(
        (entry) => `${entry.label}: ${entry.reason}`,
      ),
      unscoped,
      changed: report.settingsChanges.map(
        (change) =>
          `${change.action} ${change.site}/${change.document}/${change.key}`,
      ),
    };
    if (report.mismatches.length > 0) {
      throw new ScriptError(
        `Round-trip SHA-256 mismatch for ${report.mismatches.length} secret(s), first: ${report.mismatches[0]}`,
      );
    }
    if (summary.conflicts > 0) {
      throw new ScriptError(
        `${summary.conflicts} secret(s) already in the vault differ from the legacy value; nothing was overwritten`,
      );
    }
    return summary;
  } finally {
    await db.$client.end({ timeout: 5 });
  }
});
