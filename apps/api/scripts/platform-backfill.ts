import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { createDb, deployEnvVars, requiredEnv } from "@repo/cloud-core";
import { decryptDeployEnvValue } from "@repo/cloud-core/deploy";
import {
  applyChangeSet,
  buildClassification,
  type ChangeSet,
  countChanges,
  diffRegistry,
  planDesiredRegistry,
  planRollback,
  readExistingRegistry,
  readLegacySnapshot,
  renderClassificationYaml,
  rollbackBackfill,
} from "@repo/cloud-core/platform";
import {
  type ClassificationManifest,
  classificationManifestSchema,
  type GroupsManifest,
  groupsManifestSchema,
} from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import { runScript, ScriptError } from "./lib/runner";

/**
 * Plan 039 P2: groups, registry rows and references from `groups.yaml`.
 *
 *   platform-backfill --manifest infra/platform/groups.yaml            dry run
 *   platform-backfill --manifest infra/platform/groups.yaml --execute  write
 *   platform-backfill --rollback [--execute]  delete rows created_by 'backfill'
 *   platform-backfill --classify [--manifest <groups.yaml>] [--out <file>]
 *       P3: classify every literal env var as secret or plain. Dry run prints
 *       counts; --execute writes infra/platform/settings-classification.yaml
 *       (names and classes only). Existing entries are kept as the owner
 *       edited them. Needs DEPLOY_ENV_ENCRYPTION_KEY to read value shapes;
 *       values never leave the process.
 *
 * Idempotent: a second run over unchanged inputs plans zero writes. It reads
 * descriptive columns only and writes the `rm_*` tables only — no secret is
 * read, and no legacy table is touched (secrets move in P3).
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

async function loadManifest(path: string): Promise<GroupsManifest> {
  const candidates = [resolve(path), resolve(REPO_ROOT, path)];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new ScriptError(`Manifest not found: ${path}`);
  const parsed: unknown = Bun.YAML.parse(await readFile(found, "utf8"));
  const result = groupsManifestSchema.safeParse(parsed);
  if (!result.success) {
    throw new ScriptError(`Invalid manifest ${found}: ${result.error.message}`);
  }
  return result.data;
}

const DEFAULT_MANIFEST = "infra/platform/groups.yaml";
const DEFAULT_CLASSIFICATION = "infra/platform/settings-classification.yaml";

async function loadClassification(
  path: string,
): Promise<ClassificationManifest | null> {
  if (!existsSync(path)) return null;
  const result = classificationManifestSchema.safeParse(
    Bun.YAML.parse(await readFile(path, "utf8")),
  );
  if (!result.success) {
    throw new ScriptError(
      `Invalid classification ${path}: ${result.error.message}`,
    );
  }
  return result.data;
}

function summarize(changes: ChangeSet) {
  return {
    createGroups: changes.createGroups.length,
    updateGroups: changes.updateGroups.length,
    createResources: changes.createResources.length,
    updateResources: changes.updateResources.length,
    retireResources: changes.retireResources.length,
    createReferences: changes.createReferences.length,
    deleteReferences: changes.deleteReferences.length,
    skipped: changes.skipped.length,
  };
}

await runScript("platform-backfill", async (flags, log) => {
  const db = createDb(requiredEnv("DATABASE_URL"), { max: 1 });
  try {
    if (process.argv.includes("--rollback")) {
      const counts = flags.dryRun
        ? await planRollback(db)
        : await rollbackBackfill(db);
      await log.event(flags.dryRun ? "would-rollback" : "rolled-back", {
        ...counts,
      });
      return { rollback: true, ...counts };
    }

    if (process.argv.includes("--classify")) {
      const manifest = await loadManifest(
        argValue("--manifest") ?? DEFAULT_MANIFEST,
      );
      const { desired } = planDesiredRegistry(
        await readLegacySnapshot(db),
        manifest,
      );
      const sites = desired.resources
        .filter((resource) => resource.type === "Deniz.Web/sites")
        .map((resource) => ({
          targetId: resource.backingId,
          group: resource.group,
          site: resource.name,
        }));
      const encryptionKey = requiredEnv("DEPLOY_ENV_ENCRYPTION_KEY");
      const rows = await db
        .select()
        .from(deployEnvVars)
        .where(eq(deployEnvVars.source, "literal"));
      const literals = rows.map((row) => ({
        targetId: row.targetId,
        key: row.key,
        value: decryptDeployEnvValue(row, encryptionKey),
      }));
      const out = resolve(
        REPO_ROOT,
        argValue("--out") ?? DEFAULT_CLASSIFICATION,
      );
      const result = buildClassification(
        sites,
        literals,
        await loadClassification(out),
      );
      await log.event("classified", { ...result.report });
      if (!flags.dryRun) {
        await writeFile(out, renderClassificationYaml(result.manifest), "utf8");
      }
      return { classify: true, out, ...result.report };
    }

    const manifestPath = argValue("--manifest");
    if (manifestPath === undefined) {
      throw new ScriptError("--manifest <path> is required");
    }
    const manifest = await loadManifest(manifestPath);
    const { desired, report } = planDesiredRegistry(
      await readLegacySnapshot(db),
      manifest,
    );
    const existing = await readExistingRegistry(db);
    const changes = diffRegistry(desired, existing);

    await log.event("planned", { ...report.counts, ...summarize(changes) });
    for (const note of report.notes) await log.event("note", { note });
    for (const skipped of changes.skipped) {
      await log.event("skipped", { skipped });
    }
    for (const resource of changes.createResources) {
      await log.event("would-create", {
        group: resource.group,
        type: resource.type,
        name: resource.name,
      });
    }

    const problems = [...report.problems, ...changes.conflicts];
    for (const problem of problems) await log.event("problem", { problem });
    if (problems.length > 0) {
      throw new ScriptError(
        `${problems.length} problem(s), first: ${problems[0]}`,
      );
    }

    const summary = {
      ...summarize(changes),
      changes: countChanges(changes),
      groups: report.counts.groups,
      byType: report.counts.byType,
      references: report.counts.references,
      crossGroupReferences: report.counts.crossGroupReferences,
      deployments: report.counts.deployments,
    };
    if (flags.dryRun || summary.changes === 0) return summary;

    await applyChangeSet(db, changes, existing);

    const remaining = countChanges(
      diffRegistry(desired, await readExistingRegistry(db)),
    );
    if (remaining !== 0) {
      throw new ScriptError(
        `Backfill is not idempotent: ${remaining} change(s) still planned after applying`,
      );
    }
    return summary;
  } finally {
    await db.$client.end({ timeout: 5 });
  }
});
