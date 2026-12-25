import { createHash } from "node:crypto";

import type { DeploymentKind } from "@repo/schemas/cloud";
import {
  formatResourceId,
  type ParsedResourceId,
  type PlatformCaller,
  type SettingsEnvironmentComparison,
  type SettingsSource,
  type SettingsSourceAccepted,
  type SettingsSourcePreview,
  type SettingsSourceResult,
} from "@repo/schemas/platform";
import { and, asc, eq } from "drizzle-orm";

import type { Database } from "../db";
import { kvSecrets, rmResources } from "../db/platform-schema";
import {
  type DeployTargetRow,
  deployEnvironments,
  deployEnvVars,
  deployTargets,
  resourceConnections,
  resources,
} from "../db/schema";
import { BindingUnresolvableError, envVarAppliesTo } from "../deploy/env";
import { ConflictError } from "../errors";
import { recordActivity } from "./activity";
import type { Executor } from "./executor";
import { assertNotLocked } from "./locks";
import {
  compareEnvironments,
  isProvidedEnvRow,
  PlatformSettingError,
} from "./platform-env";
import { lockSiteSettings, readSlotSettings } from "./settings";
import { locateResource } from "./writes";

export interface SettingsSlot {
  /** `production`, `preview` or a custom environment's name. */
  label: string;
  kind: DeploymentKind;
  environmentId: string | null;
}

/**
 * Renders one slot under each source. Both calls describe the same synthetic
 * deployment, so anything derived from the deployment compares equal.
 */
export interface SlotResolvers {
  legacy(): Promise<Record<string, string>>;
  platform(): Promise<Record<string, string>>;
}

export interface SettingsSourceContext {
  db: Database;
  id: ParsedResourceId;
  target: DeployTargetRow;
  slotResolvers(slot: SettingsSlot): SlotResolvers;
}

async function slotsOf(
  db: Database,
  targetId: string,
): Promise<SettingsSlot[]> {
  const environments = await db
    .select({ id: deployEnvironments.id, name: deployEnvironments.name })
    .from(deployEnvironments)
    .where(
      and(
        eq(deployEnvironments.targetId, targetId),
        // An isolated one resolves the same way whichever source is chosen.
        eq(deployEnvironments.isolated, false),
      ),
    )
    .orderBy(asc(deployEnvironments.name));
  return [
    { label: "production", kind: "production", environmentId: null },
    { label: "preview", kind: "preview", environmentId: null },
    ...environments.map((environment) => ({
      label: environment.name,
      kind: "environment" as const,
      environmentId: environment.id,
    })),
  ];
}

type Rendered =
  | { env: Record<string, string> }
  /** `known` is a value that cannot resolve, not a fault reaching it. */
  | { unresolved: readonly string[]; known: boolean };

async function render(
  resolve: () => Promise<Record<string, string>>,
): Promise<Rendered> {
  try {
    return { env: await resolve() };
  } catch (error) {
    if (error instanceof PlatformSettingError) {
      return { unresolved: error.keys, known: !error.fault };
    }
    return error instanceof BindingUnresolvableError
      ? { unresolved: error.keys, known: true }
      : { unresolved: [], known: false };
  }
}

async function compareSlot(
  context: SettingsSourceContext,
  slot: SettingsSlot,
): Promise<SettingsEnvironmentComparison> {
  const { db, target } = context;
  const rows = await db
    .select()
    .from(deployEnvVars)
    .where(eq(deployEnvVars.targetId, target.id));
  const settings = await readSlotSettings(db, target.id, {
    kind: slot.kind,
    environmentName: slot.label,
  });
  const provided = [
    ...new Set(
      rows
        .filter(
          (row) =>
            isProvidedEnvRow(row) &&
            envVarAppliesTo(row, slot) &&
            !Object.hasOwn(settings, row.key),
        )
        .map((row) => row.key),
    ),
  ].sort();
  const resolvers = context.slotResolvers(slot);
  const legacy = await render(resolvers.legacy);
  const platform = await render(resolvers.platform);
  // A manual deploy or a pull request command builds a preview even with preview
  // deploys off, so the slot only stops counting when that cannot work today.
  const current = target.settingsSource === "platform" ? platform : legacy;
  const unused =
    slot.kind === "preview" &&
    !target.previewDeploys &&
    "unresolved" in current &&
    current.known;
  const base = {
    environment: slot.label,
    kind: slot.kind,
    provided,
    ...(unused ? { inUse: false as const } : {}),
  };
  const none = { missing: [], extra: [], different: [], same: [] };
  if ("unresolved" in legacy) {
    return {
      ...base,
      ...none,
      status: "legacy-failed",
      unresolved: [...legacy.unresolved],
    };
  }
  if ("unresolved" in platform) {
    return {
      ...base,
      ...none,
      status: "platform-failed",
      unresolved: [...platform.unresolved],
    };
  }
  const { missing, extra, different } = compareEnvironments(
    legacy.env,
    platform.env,
  );
  const changed = new Set([...missing, ...different]);
  return {
    ...base,
    status: "compared",
    missing,
    extra,
    different,
    same: Object.keys(legacy.env)
      .filter((key) => !changed.has(key))
      .sort(),
    unresolved: [],
  };
}

interface Difference {
  environment: string;
  key: string;
}

function differencesOf(
  environments: readonly SettingsEnvironmentComparison[],
): Difference[] {
  return environments.flatMap((entry) =>
    [...entry.missing, ...entry.extra, ...entry.different].map((key) => ({
      environment: entry.environment,
      key,
    })),
  );
}

/**
 * The side being switched to has to resolve. The side being left may be broken
 * only on the way back to legacy, which is the way out of a broken platform
 * document.
 */
function blockedSlots(
  environments: readonly SettingsEnvironmentComparison[],
  target: SettingsSource,
): SettingsEnvironmentComparison[] {
  return environments.filter(
    (entry) =>
      entry.inUse !== false &&
      (target === "platform"
        ? entry.status !== "compared"
        : entry.status === "legacy-failed"),
  );
}

export async function previewSettingsSource(
  context: SettingsSourceContext,
  target: SettingsSource,
): Promise<SettingsSourcePreview> {
  const environments: SettingsEnvironmentComparison[] = [];
  for (const slot of await slotsOf(context.db, context.target.id)) {
    environments.push(await compareSlot(context, slot));
  }
  const source = context.target.settingsSource;
  return {
    source,
    target,
    ready:
      source === target ||
      (blockedSlots(environments, target).length === 0 &&
        differencesOf(environments).length === 0),
    environments,
  };
}

/**
 * A digest of every stored row the comparison reads. Held in memory only, to
 * notice a write that landed while the environments were being resolved.
 */
async function inputsDigest(
  executor: Executor,
  targetId: string,
  siteRowId: string,
): Promise<{ digest: string; target: TargetInputs | undefined }> {
  const [target] = await executor
    .select({
      projectId: deployTargets.projectId,
      settingsSource: deployTargets.settingsSource,
      previewDeploys: deployTargets.previewDeploys,
      envoyProjectId: deployTargets.envoyProjectId,
      envoyPassphrase: deployTargets.envoyPassphrase,
    })
    .from(deployTargets)
    .where(eq(deployTargets.id, targetId));
  const rows = await executor
    .select()
    .from(deployEnvVars)
    .where(eq(deployEnvVars.targetId, targetId))
    .orderBy(asc(deployEnvVars.id));
  const documents = await executor
    .select({ id: rmResources.id, properties: rmResources.properties })
    .from(rmResources)
    .where(eq(rmResources.parentId, siteRowId))
    .orderBy(asc(rmResources.id));
  const environments = await executor
    .select({ id: deployEnvironments.id, name: deployEnvironments.name })
    .from(deployEnvironments)
    .where(eq(deployEnvironments.targetId, targetId))
    .orderBy(asc(deployEnvironments.id));
  const connections = target
    ? await executor
        .select({ connection: resourceConnections, resource: resources })
        .from(resourceConnections)
        .innerJoin(resources, eq(resources.id, resourceConnections.resourceId))
        .where(eq(resourceConnections.projectId, target.projectId))
        .orderBy(asc(resourceConnections.id))
    : [];
  const references = documents.flatMap((document) =>
    JSON.stringify(document.properties).includes('"vault"') ? [document] : [],
  );
  const secrets =
    references.length === 0
      ? []
      : await executor
          .select({
            id: kvSecrets.id,
            version: kvSecrets.currentVersion,
            updatedAt: kvSecrets.updatedAt,
            deletedAt: kvSecrets.deletedAt,
          })
          .from(kvSecrets)
          .orderBy(asc(kvSecrets.id));
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        target,
        rows,
        documents,
        environments,
        connections,
        secrets,
      ]),
    )
    .digest("hex");
  return { digest, target };
}

/** The target columns the comparison takes from `context.target`. */
type TargetInputs = Pick<
  DeployTargetRow,
  | "projectId"
  | "settingsSource"
  | "previewDeploys"
  | "envoyProjectId"
  | "envoyPassphrase"
>;

function sameInputs(a: TargetInputs, b: TargetInputs): boolean {
  return (
    a.projectId === b.projectId &&
    a.settingsSource === b.settingsSource &&
    a.previewDeploys === b.previewDeploys &&
    a.envoyProjectId === b.envoyProjectId &&
    a.envoyPassphrase === b.envoyPassphrase
  );
}

function changedError(): ConflictError {
  return new ConflictError(
    "Settings changed while they were being compared; preview again",
    "SETTINGS_SOURCE_CHANGED",
  );
}

function describe(differences: readonly Difference[]): string {
  return differences
    .map((entry) => `${entry.environment}:${entry.key}`)
    .join(", ");
}

/**
 * Switches which source a site's next deployment resolves from. Nothing is
 * deleted from either side, so the switch can be made again in reverse.
 */
export async function switchSettingsSource(
  context: SettingsSourceContext,
  request: {
    source: SettingsSource;
    accept: readonly SettingsSourceAccepted[];
    caller: PlatformCaller;
  },
): Promise<SettingsSourceResult> {
  const { db, id, target } = context;
  const resourceId = formatResourceId(id);
  const { row: site } = await locateResource(db, id);
  if (!site) {
    throw new ConflictError(`${resourceId} is gone`, "SETTINGS_SOURCE_CHANGED");
  }
  const before = await inputsDigest(db, target.id, site.id);
  // Loaded by the caller, so possibly older than the baseline.
  if (!before.target || !sameInputs(before.target, target)) {
    throw changedError();
  }
  const preview = await previewSettingsSource(context, request.source);
  if (preview.source === request.source) return { ...preview, changed: false };

  const blocked = blockedSlots(preview.environments, request.source);
  if (blocked.length > 0) {
    throw new ConflictError(
      `Environments do not resolve: ${blocked
        .map(
          (entry) =>
            `${entry.environment} (${entry.status === "legacy-failed" ? "legacy" : "platform"}${entry.unresolved.length > 0 ? `: ${entry.unresolved.join(", ")}` : ""})`,
        )
        .join("; ")}`,
      "SETTINGS_SOURCE_UNRESOLVABLE",
    );
  }
  const accepted = new Set(
    request.accept.map((entry) =>
      JSON.stringify([entry.environment, entry.key]),
    ),
  );
  const refused = differencesOf(preview.environments).filter(
    (entry) => !accepted.has(JSON.stringify([entry.environment, entry.key])),
  );
  if (refused.length > 0) {
    throw new ConflictError(
      `The environments differ and these were not accepted: ${describe(refused)}`,
      "SETTINGS_SOURCE_DIFFERS",
    );
  }

  await db.transaction(async (tx) => {
    const locked = await lockSiteSettings(tx, target.id);
    if (
      !locked ||
      (await inputsDigest(tx, target.id, locked.id)).digest !== before.digest
    ) {
      throw changedError();
    }
    await assertNotLocked(tx, id.group, id, "write");
    await tx
      .update(deployTargets)
      .set({ settingsSource: request.source, updatedAt: new Date() })
      .where(eq(deployTargets.id, target.id));
    await recordActivity(tx, {
      caller: request.caller,
      action: `Deniz.Web/sites/settingsSource:${request.source}`,
      resourceId,
      group: id.group,
      beforeEtag: locked.etag,
      afterEtag: locked.etag,
      operationId: null,
    });
  });
  return { ...preview, source: request.source, changed: true };
}
