import {
  dstWarnings,
  JOB_READ_ONLY_KEYS,
  JOB_WRITABLE_KEYS,
  type JobProperties,
  jobProperties,
  type ParsedResourceId,
  settingReferences,
} from "@repo/schemas/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  kvVaults,
  rmResourceGroups,
  rmResources,
} from "../../db/platform-schema";
import { NotFoundError, ValidationError } from "../../errors";
import type { Executor } from "../executor";
import type {
  ApplyResult,
  ApplyStep,
  ObservedState,
  PlatformProvider,
  ProviderContext,
  ProviderPlan,
  ProviderRequest,
  ProviderState,
} from "../provider";
import {
  jobExternalId,
  jobResolverUrl,
  parseJobProperties,
  picronJobInput,
  rebuildJobReferences,
  requireJobRow,
  SITE_TYPE,
  targetHeaders,
  targetSiteName,
} from "../scheduler/jobs";
import type { PicronClient } from "../scheduler/picron-client";
import {
  dispatchProvider,
  isCreate,
  parseProperties,
  rejectUnknownKeys,
  type TypeHandler,
} from "./shared";
import { assertResolvable } from "./web";

export interface SchedulerProviderDeps {
  picron: PicronClient;
  /** The API's own public base URL: picron resolves against it at every run. */
  resolverBaseUrl: string;
  now?: () => Date;
}

const WRITABLE: readonly string[] = JOB_WRITABLE_KEYS;
const READ_ONLY: readonly string[] = JOB_READ_ONLY_KEYS;

function pickWritable(
  source: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => WRITABLE.includes(key)),
  );
}

/**
 * Header values resolve through the vault at every run, and only plain and
 * `@vault` ones can: a data resource's connection details are a deploy-time
 * concept with no resolver here, so they are refused rather than stored and
 * failed on every fire.
 */
function assertHeadersResolvable(properties: JobProperties): void {
  const unsupported = Object.entries(targetHeaders(properties.target))
    .filter(
      ([, value]) => value.kind === "resource" || value.kind === "template",
    )
    .map(([key]) => key);
  if (unsupported.length > 0) {
    throw new ValidationError(
      `Header values of kind resource or template are not resolvable: ${unsupported.join(", ")}`,
      "SETTING_UNRESOLVABLE",
    );
  }
}

async function assertTargetSite(
  executor: Executor,
  id: ParsedResourceId,
  properties: JobProperties,
): Promise<void> {
  const site = targetSiteName(properties.target);
  if (!site) return;
  if (site.group !== null && site.group !== id.group) {
    throw new ValidationError(
      `A job can only target a site in its own group (${id.group}), not ${site.group}`,
      "CROSS_GROUP_REFERENCE",
    );
  }
  const found = await executor
    .select({ group: rmResourceGroups.name })
    .from(rmResources)
    .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
    .where(
      and(
        eq(rmResources.type, SITE_TYPE),
        eq(rmResources.name, site.name),
        isNull(rmResources.parentId),
        isNull(rmResources.deletedAt),
      ),
    );
  if (found.some((row) => row.group === id.group)) return;
  throw new NotFoundError(
    `Site ${site.name} does not exist in group ${id.group}`,
    "TARGET_SITE_NOT_FOUND",
  );
}

/** `@vault(name/secret)` carries no group and vault names are global, so the group is checked here. */
async function assertVaultsInGroup(
  executor: Executor,
  id: ParsedResourceId,
  properties: JobProperties,
): Promise<void> {
  const vaults = new Set<string>();
  for (const value of Object.values(targetHeaders(properties.target))) {
    for (const reference of settingReferences(value)) {
      if (reference.kind === "vault") vaults.add(reference.vault);
    }
  }
  if (vaults.size === 0) return;
  const found = await executor
    .select({ vault: kvVaults.name, group: rmResourceGroups.name })
    .from(kvVaults)
    .innerJoin(rmResources, eq(kvVaults.resourceId, rmResources.id))
    .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
    .where(
      and(inArray(kvVaults.name, [...vaults]), isNull(rmResources.deletedAt)),
    );
  const foreign = found.filter((row) => row.group !== id.group);
  if (foreign.length > 0) {
    throw new ValidationError(
      `A job can only read vaults in its own group (${id.group}); ${foreign
        .map((row) => `${row.vault} is in ${row.group}`)
        .join(", ")}`,
      "CROSS_GROUP_REFERENCE",
    );
  }
}

const jobHandler = (deps: SchedulerProviderDeps): TypeHandler => ({
  validate(request: ProviderRequest): ProviderState | null {
    if (request.verb === "delete" || request.verb === "purge") return null;
    const provided = request.properties ?? {};
    // Served on every read, so a get-then-put sends them back; they are never stored.
    rejectUnknownKeys(provided, [...WRITABLE, ...READ_ONLY]);
    const { current } = request;
    const existing = current !== null && !isCreate(current) ? current : null;
    const stored = existing?.properties ?? {};
    const properties = parseProperties(jobProperties, {
      ...pickWritable(stored),
      ...pickWritable(provided),
      lastRun: null,
      nextRuns: [],
    });
    assertHeadersResolvable(properties);
    return {
      properties,
      tags: request.tags ?? current?.tags ?? {},
    };
  },

  async plan(
    executor: Executor,
    request: ProviderRequest,
    desired: ProviderState | null,
  ): Promise<ProviderPlan> {
    const plan: ProviderPlan = {
      execution: "sync",
      confirmation: request.verb === "delete" || request.verb === "purge",
      retentionDays: null,
    };
    if (request.verb === "put" || request.verb === "patch") {
      if (!desired) throw new Error("A write needs a desired state");
      const properties = jobProperties.parse(desired.properties);
      await assertTargetSite(executor, request.id, properties);
      await assertVaultsInGroup(executor, request.id, properties);
      await assertResolvable(executor, targetHeaders(properties.target));
      const warnings = dstWarnings(
        properties.schedule.expression,
        properties.schedule.timeZone,
        (deps.now ?? (() => new Date()))(),
      );
      if (warnings.length > 0) plan.warnings = warnings;
    }
    return plan;
  },

  async apply(context: ProviderContext, step: ApplyStep): Promise<ApplyResult> {
    const externalId = jobExternalId(step.id);
    if (step.action === "delete" || step.action === "purge") {
      await deps.picron.deleteJob(externalId);
      return { backing: null };
    }
    if (!step.desired) throw new Error("A write needs a desired state");
    const properties = jobProperties.parse(step.desired.properties);
    const row = await requireJobRow(context.db, step.id);
    await deps.picron.upsertJob(
      externalId,
      picronJobInput(
        step.id,
        properties,
        jobResolverUrl(deps.resolverBaseUrl, externalId),
      ),
    );
    // A sync modify leaves the row on its old properties; the pipeline reads
    // them back from here, so the new ones must already be stored.
    await context.db
      .update(rmResources)
      .set({ properties: step.desired.properties })
      .where(eq(rmResources.id, row.id));
    await rebuildJobReferences(context.db, row, properties, context.caller);
    return { backing: null };
  },

  async readBack(context, step): Promise<ObservedState | null> {
    if (!step.current) return null;
    const row = await requireJobRow(context.db, step.id);
    const properties = parseJobProperties(row);
    const job = await deps.picron.getJob(jobExternalId(step.id));
    if (!job) return null;
    // lastRun and nextRuns are computed when the job is served, not stored.
    return { properties, physicalName: null };
  },
});

/** Only the platform seeds the scheduler itself; it cannot be written through the API. */
const READ_ONLY_TYPES = {
  "Deniz.Scheduler/schedulers":
    "the scheduler is a system resource declared in the manifest",
} as const;

export function createSchedulerProvider(
  deps: SchedulerProviderDeps,
): PlatformProvider {
  return dispatchProvider(
    "Deniz.Scheduler",
    { "Deniz.Scheduler/jobs": jobHandler(deps) },
    READ_ONLY_TYPES,
  );
}
