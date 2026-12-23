import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  createDb,
  type Database,
  deployEnvVars,
  deployTargets,
  projects,
  requiredEnv,
} from "@repo/cloud-core";
import {
  createDeployBindingResolvers,
  decryptDeployEnvValue,
  encryptDeployEnvValue,
} from "@repo/cloud-core/deploy";
import {
  countChanges,
  createResourceReader,
  DEFAULT_KMS_DIRECTORY,
  diffRegistry,
  loadRootKeyRing,
  planDesiredRegistry,
  readExistingRegistry,
  readLegacySnapshot,
  readSecretValue,
  readSiteSettings,
  readSlotSettings,
  referenceSiteOf,
  type ShadowResolution,
  shadowResolveDeploymentEnv,
} from "@repo/cloud-core/platform";
import { groupsManifestSchema } from "@repo/schemas/platform";
import { and, eq } from "drizzle-orm";

import { runScript, ScriptError } from "./lib/runner";

/**
 * Plan 039 section 5 harness. Read-only against the database; prints counts,
 * key names and verdicts, never values.
 *
 *   platform-parity [--site <name>] [--manifest groups.yaml]
 *       1. Environment parity: for every site, for a synthetic production and
 *          a synthetic preview deployment (never inserted), resolve with the
 *          legacy resolver and with the platform resolver and compare
 *          key -> sha256(value). Exits non-zero unless every site is identical.
 *       5. Registry completeness: the backfill plans zero writes.
 *   platform-parity --render-legacy <site> [--execute]
 *       Writes the site's platform settings back into its legacy literal rows
 *       (the rollback step before flipping settingsSource to legacy). Dry run
 *       by default. Rows that are bindings or templates, and keys with several
 *       scoped rows, are reported and left alone.
 *
 * Not implemented here: route parity (5.2), live credential checks (5.3),
 * reference completeness (5.4), the Terraform zero diff (5.6).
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

const databaseHosts = {
  postgresInternal: process.env.POSTGRES_INTERNAL_HOST ?? "postgres:5432",
  postgresExternal:
    process.env.POSTGRES_EXTERNAL_HOST ?? "postgres.denizlg24.com:5433",
  mongodbInternal: process.env.MONGODB_INTERNAL_HOST ?? "mongodb:27017",
  mongodbExternal:
    process.env.MONGODB_EXTERNAL_HOST ?? "mongodb.denizlg24.com:27018",
  redisInternal: process.env.REDIS_INTERNAL_HOST ?? "redis:6379",
  redisExternal: process.env.REDIS_EXTERNAL_HOST ?? "redis.denizlg24.com:6380",
};

interface SiteVerdict {
  site: string;
  kind: "production" | "preview";
  status: ShadowResolution["status"];
  identical: boolean;
  missing: string[];
  extra: string[];
  different: string[];
  error?: string;
}

function verdictOf(
  site: string,
  kind: SiteVerdict["kind"],
  result: ShadowResolution,
): SiteVerdict {
  if (result.status === "compared") {
    return {
      site,
      kind,
      status: result.status,
      identical: result.diff.identical,
      missing: result.diff.missing,
      extra: result.diff.extra,
      different: result.diff.different,
    };
  }
  return {
    site,
    kind,
    status: result.status,
    identical: false,
    missing: [],
    extra: [],
    different: result.status === "platform-failed" ? [...result.keys] : [],
    error: result.error,
  };
}

async function renderLegacy(
  db: Database,
  siteName: string,
  execute: boolean,
  log: Parameters<Parameters<typeof runScript>[1]>[1],
) {
  const envKey = requiredEnv("DEPLOY_ENV_ENCRYPTION_KEY");
  const kms = loadRootKeyRing(
    process.env.PLATFORM_KMS_DIR ?? DEFAULT_KMS_DIRECTORY,
  );
  const [target] = await db
    .select({ id: deployTargets.id })
    .from(deployTargets)
    .where(eq(deployTargets.name, siteName));
  if (!target) throw new ScriptError(`No deploy target named ${siteName}`);
  const settings = await readSiteSettings(db, target.id);
  const rows = await db
    .select()
    .from(deployEnvVars)
    .where(eq(deployEnvVars.targetId, target.id));

  const counts = { written: 0, unchanged: 0, skipped: 0 };
  for (const [key, setting] of Object.entries(settings).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const keyRows = rows.filter((row) => row.key === key);
    if (setting.kind !== "plain" && setting.kind !== "vault") {
      counts.skipped += 1;
      await log.event("skipped", {
        key,
        reason: "not a plain or vault setting",
      });
      continue;
    }
    if (keyRows.length > 1 || keyRows.some((row) => row.source !== "literal")) {
      counts.skipped += 1;
      await log.event("skipped", {
        key,
        reason: "binding, template or several scoped rows",
      });
      continue;
    }
    const value =
      setting.kind === "plain"
        ? setting.value
        : await readSecretValue({ db, kms }, setting.vault, setting.secret);
    const [row] = keyRows;
    if (row && decryptDeployEnvValue(row, envKey) === value) {
      counts.unchanged += 1;
      continue;
    }
    counts.written += 1;
    if (!execute) continue;
    const cipher = encryptDeployEnvValue(value, envKey);
    const stored = {
      encryptedValue: cipher.encrypted,
      valueIv: cipher.iv,
      valueAuthTag: cipher.authTag,
    };
    if (row) {
      await db
        .update(deployEnvVars)
        .set(stored)
        .where(and(eq(deployEnvVars.id, row.id)));
    } else {
      await db
        .insert(deployEnvVars)
        .values({ targetId: target.id, key, source: "literal", ...stored });
    }
  }
  return { renderLegacy: siteName, ...counts };
}

await runScript("platform-parity", async (flags, log) => {
  const db = createDb(requiredEnv("DATABASE_URL"), { max: 2 });
  try {
    const renderSite = argValue("--render-legacy");
    if (renderSite !== undefined) {
      return await renderLegacy(db, renderSite, !flags.dryRun, log);
    }

    const envKey = requiredEnv("DEPLOY_ENV_ENCRYPTION_KEY");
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
    const only = argValue("--site");

    const targets = await db
      .select({
        target: deployTargets,
        projectSlug: projects.slug,
        projectName: projects.name,
        projectId: projects.id,
      })
      .from(deployTargets)
      .innerJoin(projects, eq(deployTargets.projectId, projects.id));

    const verdicts: SiteVerdict[] = [];
    let sites = 0;
    for (const entry of targets.sort((a, b) =>
      a.target.name.localeCompare(b.target.name),
    )) {
      const { target } = entry;
      if (only !== undefined && target.name !== only) continue;
      sites += 1;
      const rows = await db
        .select()
        .from(deployEnvVars)
        .where(eq(deployEnvVars.targetId, target.id));
      const site = await referenceSiteOf(db, target.id);
      for (const kind of ["production", "preview"] as const) {
        const id = randomUUID();
        const result = await shadowResolveDeploymentEnv({
          rows,
          deployment: {
            id,
            sha: "0".repeat(40),
            ref: "parity",
            hostname: `parity-${id.slice(0, 8)}.invalid`,
            kind,
            environmentId: null,
            environmentName: kind,
          },
          project: { slug: entry.projectSlug, name: entry.projectName },
          resolvers: createDeployBindingResolvers({
            db,
            projectId: entry.projectId,
            projectSlug: entry.projectSlug,
            deploymentId: id,
            deploymentKind: kind,
            environmentId: null,
            databaseEncryptionSecret: databaseKey,
            databaseHosts,
            meilisearchUrl:
              process.env.DEPLOY_MEILISEARCH_URL ??
              requiredEnv("MEILISEARCH_URL"),
            s3Endpoint:
              process.env.DEPLOY_S3_ENDPOINT ?? "https://api.denizlg24.com/v2",
            s3Region: process.env.DEPLOY_S3_REGION ?? "auto",
            s3CredentialEncryptionKey: requiredEnv(
              "S3_CREDENTIAL_ENCRYPTION_KEY",
            ),
            issueS3CredentialIfMissing: false,
          }),
          decrypt: (row) => decryptDeployEnvValue(row, envKey),
          settings: await readSlotSettings(db, target.id, { kind }),
          readResource: site
            ? createResourceReader(db, {
                ...site,
                deploymentKind: kind,
                environmentId: null,
                encryptionSecret: databaseKey,
                hosts: databaseHosts,
              })
            : async () => null,
          readSecret: (vault, secret) =>
            readSecretValue({ db, kms }, vault, secret),
        });
        const verdict = verdictOf(target.name, kind, result);
        verdicts.push(verdict);
        await log.event("environment", { ...verdict });
      }
    }
    if (only !== undefined && sites === 0) {
      throw new ScriptError(`No deploy target named ${only}`);
    }

    let registryIdempotent: boolean | null = null;
    const manifestPath = resolve(
      REPO_ROOT,
      argValue("--manifest") ?? "infra/platform/groups.yaml",
    );
    if (existsSync(manifestPath)) {
      const manifest = groupsManifestSchema.parse(
        Bun.YAML.parse(await readFile(manifestPath, "utf8")),
      );
      const { desired } = planDesiredRegistry(
        await readLegacySnapshot(db),
        manifest,
      );
      registryIdempotent =
        countChanges(diffRegistry(desired, await readExistingRegistry(db))) ===
        0;
    }

    const failing = verdicts.filter((verdict) => !verdict.identical);
    const failingSites = [...new Set(failing.map((verdict) => verdict.site))];
    const summary = {
      sites,
      environmentsChecked: verdicts.length,
      identicalSites: sites - failingSites.length,
      failingSites,
      registryIdempotent,
    };
    if (failingSites.length > 0 || registryIdempotent === false) {
      throw new ScriptError(`Parity failed: ${JSON.stringify(summary)}`);
    }
    return summary;
  } finally {
    await db.$client.end({ timeout: 5 });
  }
});
