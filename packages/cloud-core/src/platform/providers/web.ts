import {
  type CreateDeployTargetRequest,
  createDeployTargetRequestSchema,
  type UpdateDeployTargetInput,
  updateDeployTargetInputSchema,
} from "@repo/schemas/cloud";
import {
  type DeploySiteRequest,
  type DeploySiteResponse,
  domainProperties,
  type ParsedResourceId,
  type PlatformCaller,
  type PutSiteEnvironmentRequest,
  SCHEDULER_JOB_TYPE,
  type SettingsSource,
  type SettingsSourcePreview,
  type SettingsSourceRequest,
  type SettingsSourceResult,
  type SettingValue,
  type SiteEnvironment,
  settingReferences,
  settingsProperties,
  siteCreateProperties,
  siteProperties,
} from "@repo/schemas/platform";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Database } from "../../db";
import { rmReferences, rmResources } from "../../db/platform-schema";
import {
  type DeployDomainRow,
  type DeployTargetRow,
  deployDomains,
  deployEnvironments,
  deployTargets,
  kvSecrets,
  kvVaults,
  projects,
  users,
} from "../../db/schema";
import {
  assertCanBecomePrimary,
  assertDeployTargetShape,
  createDeployDomain,
  type DomainContext,
  defaultDomainMode,
  deleteDeployDomain,
  loadDeployDomain,
  setDeployDomainRedirect,
  setPrimaryDeployDomain,
  updateDeployTarget,
} from "../../deploy";
import { ConflictError, NotFoundError, ValidationError } from "../../errors";
import { legacyDomainProperties, legacySiteProperties } from "../backfill";
import { stableJson } from "../backfill-diff";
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
  findReferencedResource,
  type ReferenceSite,
  resourceHasProperty,
} from "../resource-references";
import {
  lockSiteSettings,
  SITE_SETTINGS_NAME,
  syncSettingReferences,
  writeSiteSettings,
} from "../settings";
import { locateResource } from "../writes";
import {
  changedKeys,
  dispatchProvider,
  isCreate,
  lastNameOf,
  nameOf,
  parseProperties,
  rejectUnknownKeys,
  type TypeHandler,
} from "./shared";

const SITE_BACKING = "deploy_target";
const DOMAIN_BACKING = "deploy_domain";

export interface CreatedSite {
  target: DeployTargetRow;
  projectSlug: string;
  hostname: string;
  /** The target exists; the first deployment could not be queued. */
  warning: string | null;
}

/**
 * The deploy-target operations the Forge routes already run, handed in because
 * they need the agent, Cloudflare and GitHub clients the API process owns.
 */
export interface SiteOperations {
  /**
   * `prepare` runs once the target exists and before its first deployment is
   * queued; the row it returns is the one deployed.
   */
  create(
    input: CreateDeployTargetRequest,
    ownerId: string,
    prepare?: (target: DeployTargetRow) => Promise<DeployTargetRow>,
  ): Promise<CreatedSite>;
  remove(target: DeployTargetRow): Promise<void>;
  /**
   * Queues a deployment of the head of `ref` (the production branch when
   * omitted) as the Forge routes do, or with `sha` a production deployment of
   * that commit, or one into `environment`. Refuses a paused target with
   * `TARGET_PAUSED`.
   */
  deploy(
    target: DeployTargetRow,
    request: DeploySiteRequest,
    ownerId: string,
  ): Promise<DeploySiteResponse>;
  /** Compares, then switches, what a site's environment is resolved from. */
  settingsSource: {
    preview(
      id: ParsedResourceId,
      target: DeployTargetRow,
      source: SettingsSource,
    ): Promise<SettingsSourcePreview>;
    switch(
      id: ParsedResourceId,
      target: DeployTargetRow,
      request: SettingsSourceRequest,
      caller: PlatformCaller,
    ): Promise<SettingsSourceResult>;
  };
}

/** A site's isolated environments; one that is not isolated is refused a write. */
export interface SiteEnvironmentOperations {
  get(target: DeployTargetRow, name: string): Promise<SiteEnvironment>;
  put(
    target: DeployTargetRow,
    name: string,
    request: PutSiteEnvironmentRequest,
  ): Promise<SiteEnvironment>;
  remove(target: DeployTargetRow, name: string): Promise<SiteEnvironment>;
}

export interface WebProviderDeps {
  sites: SiteOperations;
  domainContext: DomainContext;
  /** Re-renders the Caddy routes after a domain change, as the Forge routes do. */
  republishRoutes(targetId: string): Promise<void>;
}

type SiteProperties = ReturnType<typeof siteProperties.parse>;
type DomainProperties = ReturnType<typeof domainProperties.parse>;

const SITE_KEYS = Object.keys(siteProperties.shape);
const DOMAIN_KEYS = Object.keys(domainProperties.shape);

function parentSiteId(id: ParsedResourceId): ParsedResourceId {
  return { group: id.group, type: "Deniz.Web/sites", names: [nameOf(id)] };
}

/** The deploy target behind the site a child resource hangs off. */
async function siteTarget(
  executor: Executor,
  id: ParsedResourceId,
): Promise<{ siteRowId: string; groupId: string; target: DeployTargetRow }> {
  const { row } = await locateResource(executor, parentSiteId(id));
  if (!row) {
    throw new NotFoundError(`Site ${nameOf(id)} not found`, "PARENT_NOT_FOUND");
  }
  if (row.backingType !== SITE_BACKING || row.backingId === null) {
    throw new ConflictError(
      `Site ${nameOf(id)} is not backed by a deploy target`,
      "SITE_NOT_BACKED",
    );
  }
  const [target] = await executor
    .select()
    .from(deployTargets)
    .where(eq(deployTargets.id, row.backingId))
    .limit(1);
  if (!target) {
    throw new NotFoundError("Deploy target not found", "TARGET_NOT_FOUND");
  }
  return { siteRowId: row.id, groupId: row.groupId, target };
}

async function backingTarget(
  executor: Executor,
  backingId: string,
): Promise<DeployTargetRow | null> {
  const [target] = await executor
    .select()
    .from(deployTargets)
    .where(eq(deployTargets.id, backingId))
    .limit(1);
  return target ?? null;
}

async function ownerId(db: Database): Promise<string> {
  const [owner] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "superuser"), eq(users.status, "active")))
    .orderBy(asc(users.createdAt))
    .limit(1);
  if (!owner) {
    throw new NotFoundError("No owner account exists", "OWNER_NOT_FOUND");
  }
  return owner.id;
}

function createRequest(
  name: string,
  properties: ReturnType<typeof siteCreateProperties.parse>,
  project: { projectId: string } | { slug: string },
): CreateDeployTargetRequest {
  const request = parseProperties(createDeployTargetRequestSchema, {
    name,
    ...("projectId" in project
      ? { projectId: project.projectId }
      : { project: { slug: project.slug, name: project.slug } }),
    repoOwner: properties.repository.owner,
    repoName: properties.repository.name,
    productionBranch: properties.repository.productionBranch,
    rootDirectory: properties.rootDirectory,
    framework: properties.framework,
    builder: properties.builder,
    runtime: properties.runtime,
    runtimeVersion: properties.runtimeVersion,
    installCommand: properties.installCommand,
    buildCommand: properties.buildCommand,
    startCommand: properties.startCommand,
    dockerfilePath: properties.dockerfilePath,
    healthPath: properties.healthPath,
    healthTimeoutMs: properties.healthTimeoutMs,
    memoryReservationMb: properties.memoryReservationMb,
    memoryLimitMb: properties.memoryLimitMb,
    cpuLimit: properties.cpuLimit,
    autoDeploy: properties.autoDeploy,
    previewDeploys: properties.previewDeploys,
    productionTrigger: properties.productionTrigger,
  });
  if (
    request.memoryLimitMb !== null &&
    request.memoryLimitMb !== undefined &&
    request.memoryLimitMb < request.memoryReservationMb
  ) {
    throw new ValidationError(
      "Memory ceiling must be at least the reservation",
      "INVALID_MEMORY_LIMIT",
    );
  }
  return request;
}

/** Only what differs, so a patch never rewrites a field nobody asked to change. */
function sitePatch(
  current: SiteProperties,
  desired: SiteProperties,
): UpdateDeployTargetInput {
  const patch: Record<string, unknown> = {};
  const set = (key: string, before: unknown, after: unknown) => {
    if (before !== after) patch[key] = after;
  };
  set("repoOwner", current.repository.owner, desired.repository.owner);
  set("repoName", current.repository.name, desired.repository.name);
  set(
    "productionBranch",
    current.repository.productionBranch,
    desired.repository.productionBranch,
  );
  set("rootDirectory", current.rootDirectory, desired.rootDirectory);
  set("framework", current.framework, desired.framework);
  set("builder", current.builder, desired.builder);
  set("runtime", current.runtime, desired.runtime);
  set("runtimeVersion", current.runtimeVersion, desired.runtimeVersion);
  set("installCommand", current.installCommand, desired.installCommand);
  set("buildCommand", current.buildCommand, desired.buildCommand);
  set("startCommand", current.startCommand, desired.startCommand);
  set("dockerfilePath", current.dockerfilePath, desired.dockerfilePath);
  set("healthPath", current.healthPath, desired.healthPath);
  set("healthTimeoutMs", current.healthTimeoutMs, desired.healthTimeoutMs);
  set(
    "memoryReservationMb",
    current.memoryReservationMb,
    desired.memoryReservationMb,
  );
  set("memoryLimitMb", current.memoryLimitMb, desired.memoryLimitMb);
  set("cpuLimit", current.cpuLimit, desired.cpuLimit);
  set("autoDeploy", current.autoDeploy, desired.autoDeploy);
  set("previewDeploys", current.previewDeploys, desired.previewDeploys);
  set(
    "productionTrigger",
    current.productionTrigger,
    desired.productionTrigger,
  );
  return parseProperties(updateDeployTargetInputSchema, patch);
}

/**
 * Mirrors the live, non-retired domains of a target into its registry
 * children: a domain added, renamed, promoted or retired through any path
 * changes its siblings too, and a stale child would report the old truth.
 * A child without a backing row is a create in flight and belongs to the
 * pipeline.
 */
export async function syncDomainRows(
  db: Database,
  site: { rowId: string; groupId: string; targetId: string },
  caller: PlatformCaller,
): Promise<void> {
  const live = await db
    .select()
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.targetId, site.targetId),
        isNull(deployDomains.retiredAt),
      ),
    );
  const children = await db
    .select()
    .from(rmResources)
    .where(
      and(
        eq(rmResources.parentId, site.rowId),
        eq(rmResources.type, "Deniz.Web/sites/domains"),
        isNull(rmResources.deletedAt),
      ),
    );
  const childByName = new Map(children.map((child) => [child.name, child]));
  const liveHostnames = new Set(live.map((domain) => domain.hostname));
  const now = new Date();
  await db.transaction(async (tx) => {
    for (const domain of live) {
      const properties = domainProperties.parse(legacyDomainProperties(domain));
      const child = childByName.get(domain.hostname);
      if (!child) {
        await tx.insert(rmResources).values({
          groupId: site.groupId,
          type: "Deniz.Web/sites/domains",
          name: domain.hostname,
          parentId: site.rowId,
          physicalName: domain.hostname,
          properties,
          backingType: DOMAIN_BACKING,
          backingId: domain.id,
          createdBy: caller,
          lastModifiedBy: caller,
        });
      } else if (
        child.backingId !== null &&
        stableJson(child.properties) !== stableJson(properties)
      ) {
        await tx
          .update(rmResources)
          .set({
            properties,
            etag: sql`${rmResources.etag} + 1`,
            lastModifiedAt: now,
            lastModifiedBy: caller,
          })
          .where(eq(rmResources.id, child.id));
      }
    }
    const gone = children
      .filter((child) => child.backingId !== null)
      .filter((child) => !liveHostnames.has(child.name))
      .map((child) => child.id);
    if (gone.length > 0) {
      await tx.delete(rmResources).where(inArray(rmResources.id, gone));
    }
  });
}

/** The registry-side entry point for domain changes made outside a platform write. */
export async function syncDomainRowsForTarget(
  db: Database,
  targetId: string,
  caller: PlatformCaller,
): Promise<void> {
  const [site] = await db
    .select({ id: rmResources.id, groupId: rmResources.groupId })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.type, "Deniz.Web/sites"),
        eq(rmResources.backingType, SITE_BACKING),
        eq(rmResources.backingId, targetId),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  if (!site) return;
  await syncDomainRows(
    db,
    { rowId: site.id, groupId: site.groupId, targetId },
    caller,
  );
}

/** A site a scheduler job targets cannot be deleted from under it. */
async function assertNoScheduledJobs(
  executor: Executor,
  siteRowId: string,
): Promise<void> {
  const [caller] = await executor
    .select({ id: rmReferences.id })
    .from(rmReferences)
    .innerJoin(rmResources, eq(rmReferences.fromResourceId, rmResources.id))
    .where(
      and(
        eq(rmReferences.toResourceId, siteRowId),
        eq(rmResources.type, SCHEDULER_JOB_TYPE),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  if (caller) {
    throw new ConflictError(
      "A scheduler job still targets this site",
      "RESOURCE_REFERENCED",
    );
  }
}

const siteHandler = (deps: WebProviderDeps): TypeHandler => ({
  validate(request: ProviderRequest): ProviderState | null {
    if (request.verb === "delete" || request.verb === "purge") return null;
    const provided = request.properties ?? {};
    rejectUnknownKeys(provided, SITE_KEYS);
    const { current } = request;
    if (current === null || isCreate(current)) {
      if (provided.pausedAt !== undefined && provided.pausedAt !== null) {
        throw new ValidationError(
          "pausedAt is set by pausing the site",
          "READ_ONLY_PROPERTY",
        );
      }
      const properties = parseProperties(siteCreateProperties, provided);
      createRequest(nameOf(request.id), properties, {
        slug: properties.projectSlug,
      });
      const settings =
        request.settings === undefined
          ? undefined
          : parseProperties(settingsProperties, request.settings).values;
      return {
        properties,
        tags: request.tags ?? {},
        ...(settings === undefined ? {} : { settings }),
      };
    }
    if (request.settings !== undefined) {
      throw new ValidationError(
        "settings can only be sent when the site is created; they are their own resource afterwards",
        "SETTINGS_ON_UPDATE",
      );
    }
    const existing = parseProperties(siteProperties, current.properties);
    if (
      provided.projectSlug !== undefined &&
      provided.projectSlug !== existing.projectSlug
    ) {
      throw new ValidationError(
        "projectSlug cannot be changed after creation",
        "IMMUTABLE_PROPERTY",
      );
    }
    if (
      provided.pausedAt !== undefined &&
      stableJson(provided.pausedAt) !== stableJson(existing.pausedAt)
    ) {
      throw new ValidationError(
        "pausedAt is set by pausing or resuming the site",
        "READ_ONLY_PROPERTY",
      );
    }
    const desired = parseProperties(siteProperties, {
      ...existing,
      ...provided,
    });
    sitePatch(existing, desired);
    assertDeployTargetShape({
      memoryReservationMb: desired.memoryReservationMb,
      memoryLimitMb: desired.memoryLimitMb,
      runtime: desired.runtime,
      runtimeVersion: desired.runtimeVersion,
    });
    return { properties: desired, tags: request.tags ?? current.tags };
  },

  async plan(
    executor: Executor,
    request: ProviderRequest,
    desired: ProviderState | null,
  ): Promise<ProviderPlan> {
    if (request.verb === "delete" || request.verb === "purge") {
      if (request.current) {
        await assertNoScheduledJobs(executor, request.current.rowId);
      }
      return { execution: "async", confirmation: true, retentionDays: null };
    }
    if (!isCreate(request.current)) {
      return { execution: "sync", confirmation: false, retentionDays: null };
    }
    if (desired?.settings !== undefined) {
      await assertResolvable(executor, desired.settings);
    }
    const properties = parseProperties(
      siteCreateProperties,
      desired?.properties,
    );
    const [project] = await executor
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.slug, properties.projectSlug))
      .limit(1);
    if (project) {
      const [sibling] = await executor
        .select({ id: deployTargets.id })
        .from(deployTargets)
        .where(
          and(
            eq(deployTargets.projectId, project.id),
            eq(deployTargets.name, nameOf(request.id)),
          ),
        )
        .limit(1);
      if (sibling) {
        throw new ConflictError(
          `Project ${properties.projectSlug} already has a deployment named ${nameOf(request.id)} outside the registry`,
          "PHYSICAL_NAME_TAKEN",
        );
      }
    }
    return { execution: "async", confirmation: false, retentionDays: null };
  },

  async apply(context: ProviderContext, step: ApplyStep): Promise<ApplyResult> {
    const { db } = context;
    if (step.action === "create") {
      const properties = parseProperties(
        siteCreateProperties,
        step.desired?.properties,
      );
      const [project] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.slug, properties.projectSlug))
        .limit(1);
      const settings = step.desired?.settings;
      const current = step.current;
      const created = await deps.sites.create(
        createRequest(
          nameOf(step.id),
          properties,
          project
            ? { projectId: project.id }
            : { slug: properties.projectSlug },
        ),
        await ownerId(db),
        settings === undefined || Object.keys(settings).length === 0
          ? undefined
          : (target) =>
              storeCreateSettings(db, {
                target,
                rowId: current?.rowId,
                settings,
                caller: context.caller,
              }),
      );
      if (step.current) {
        const [row] = await db
          .select({ groupId: rmResources.groupId })
          .from(rmResources)
          .where(eq(rmResources.id, step.current.rowId))
          .limit(1);
        if (row) {
          await syncDomainRows(
            db,
            {
              rowId: step.current.rowId,
              groupId: row.groupId,
              targetId: created.target.id,
            },
            context.caller,
          );
        }
      }
      return { backing: { type: SITE_BACKING, id: created.target.id } };
    }
    const backingId = step.current?.backing?.id;
    if (backingId === undefined) return { backing: null };
    const target = await backingTarget(db, backingId);
    if (step.action === "delete") {
      if (target) await deps.sites.remove(target);
      return { backing: null };
    }
    if (step.action === "modify" && target && step.desired && step.current) {
      const patch = sitePatch(
        parseProperties(siteProperties, step.current.properties),
        parseProperties(siteProperties, step.desired.properties),
      );
      if (Object.keys(patch).length > 0) {
        await updateDeployTarget(db, target, patch);
      }
    }
    return { backing: null };
  },

  async readBack(context, step): Promise<ObservedState | null> {
    if (!step.backing) return null;
    const target = await backingTarget(context.db, step.backing.id);
    if (!target) return null;
    const [project] = await context.db
      .select({ slug: projects.slug })
      .from(projects)
      .where(eq(projects.id, target.projectId))
      .limit(1);
    return {
      properties: siteProperties.parse(
        legacySiteProperties(target, project?.slug ?? ""),
      ),
      physicalName: target.name,
    };
  },
});

function domainRowProperties(row: DeployDomainRow): DomainProperties {
  return domainProperties.parse(legacyDomainProperties(row));
}

const domainHandler = (deps: WebProviderDeps): TypeHandler => ({
  validate(request: ProviderRequest): ProviderState | null {
    if (request.verb === "delete" || request.verb === "purge") return null;
    const provided = request.properties ?? {};
    rejectUnknownKeys(provided, DOMAIN_KEYS);
    const hostname = lastNameOf(request.id);
    const { current } = request;
    if (provided.hostname !== undefined && provided.hostname !== hostname) {
      throw new ValidationError(
        "hostname is the resource name; add the new name as its own domain",
        "READ_ONLY_PROPERTY",
      );
    }
    if (current === null || isCreate(current)) {
      if (
        (provided.origin !== undefined && provided.origin !== "manual") ||
        (provided.status !== undefined && provided.status !== "pending")
      ) {
        throw new ValidationError(
          "origin and status are set by the platform",
          "READ_ONLY_PROPERTY",
        );
      }
      if (provided.redirectTo !== undefined && provided.redirectTo !== null) {
        throw new ValidationError(
          "Add the domain first, then set its redirect",
          "INVALID_DOMAIN_UPDATE",
        );
      }
      const properties = parseProperties(domainProperties, {
        hostname,
        mode:
          provided.mode ??
          defaultDomainMode(hostname, deps.domainContext.zoneName),
        origin: "manual",
        isPrimary: provided.isPrimary ?? false,
        redirectTo: null,
        status: "pending",
      });
      return { properties, tags: request.tags ?? {} };
    }
    const existing = parseProperties(domainProperties, current.properties);
    const changed = changedKeys(provided, existing);
    if (changed.includes("origin") || changed.includes("status")) {
      throw new ValidationError(
        "origin and status are set by the platform",
        "READ_ONLY_PROPERTY",
      );
    }
    if (changed.includes("mode")) {
      throw new ValidationError(
        "mode cannot be changed after creation",
        "IMMUTABLE_PROPERTY",
      );
    }
    if (provided.isPrimary === false && existing.isPrimary) {
      throw new ValidationError(
        "Make another domain primary instead",
        "INVALID_DOMAIN_UPDATE",
      );
    }
    if (changed.includes("isPrimary") && changed.includes("redirectTo")) {
      throw new ValidationError(
        "Choose either a primary domain or a redirect, not both",
        "INVALID_DOMAIN_UPDATE",
      );
    }
    return {
      properties: parseProperties(domainProperties, {
        ...existing,
        ...provided,
      }),
      tags: request.tags ?? current.tags,
    };
  },

  async plan(
    executor: Executor,
    request: ProviderRequest,
  ): Promise<ProviderPlan> {
    const { current } = request;
    if (request.verb === "delete" || request.verb === "purge") {
      if (current?.backing) {
        const [row] = await executor
          .select()
          .from(deployDomains)
          .where(eq(deployDomains.id, current.backing.id))
          .limit(1);
        if (row && row.origin === "generated" && row.retiredAt === null) {
          throw new ConflictError(
            "A generated domain is retired automatically once a domain you added is active",
            "DOMAIN_GENERATED",
          );
        }
      }
      return { execution: "async", confirmation: false, retentionDays: null };
    }
    await siteTarget(executor, request.id);
    if (!isCreate(current)) {
      if (current?.backing && request.properties?.isPrimary === true) {
        const [row] = await executor
          .select()
          .from(deployDomains)
          .where(eq(deployDomains.id, current.backing.id))
          .limit(1);
        if (row && !row.isPrimary) await assertCanBecomePrimary(executor, row);
      }
      return { execution: "sync", confirmation: false, retentionDays: null };
    }
    const [taken] = await executor
      .select({ id: deployDomains.id })
      .from(deployDomains)
      .where(eq(deployDomains.hostname, lastNameOf(request.id)))
      .limit(1);
    if (taken) {
      throw new ConflictError(
        `${lastNameOf(request.id)} is already a domain outside the registry`,
        "PHYSICAL_NAME_TAKEN",
      );
    }
    return { execution: "async", confirmation: false, retentionDays: null };
  },

  async apply(context: ProviderContext, step: ApplyStep): Promise<ApplyResult> {
    const { db } = context;
    const site = await siteTarget(db, step.id);
    const rows = {
      rowId: site.siteRowId,
      groupId: site.groupId,
      targetId: site.target.id,
    };
    if (step.action === "create") {
      const desired = parseProperties(
        domainProperties,
        step.desired?.properties,
      );
      const created = await createDeployDomain(deps.domainContext, {
        targetId: site.target.id,
        hostname: lastNameOf(step.id),
        mode: desired.mode,
        isPrimary: desired.isPrimary,
      });
      if (created.status === "active") {
        await deps.republishRoutes(site.target.id);
      }
      await syncDomainRows(db, rows, context.caller);
      return { backing: { type: DOMAIN_BACKING, id: created.id } };
    }
    const backingId = step.current?.backing?.id;
    if (backingId === undefined) return { backing: null };
    const row = await loadDeployDomain(db, backingId);
    if (step.action === "delete") {
      await deleteDeployDomain(deps.domainContext, row);
    } else if (step.action === "modify" && step.desired && step.current) {
      const current = parseProperties(
        domainProperties,
        step.current.properties,
      );
      const desired = parseProperties(
        domainProperties,
        step.desired.properties,
      );
      if (current.redirectTo !== desired.redirectTo) {
        await setDeployDomainRedirect(
          deps.domainContext,
          row,
          desired.redirectTo,
        );
      } else if (!current.isPrimary && desired.isPrimary) {
        await setPrimaryDeployDomain(deps.domainContext, row);
      }
    }
    await deps.republishRoutes(site.target.id);
    await syncDomainRows(db, rows, context.caller);
    return { backing: null };
  },

  async readBack(context, step): Promise<ObservedState | null> {
    if (!step.backing) return null;
    const [row] = await context.db
      .select()
      .from(deployDomains)
      .where(eq(deployDomains.id, step.backing.id))
      .limit(1);
    if (!row) return null;
    return { properties: domainRowProperties(row), physicalName: row.hostname };
  },
});

type SettingsValues = Record<string, SettingValue>;

/**
 * Registers the new target against its still-`Creating` registry row so the
 * settings document can hang off it, then makes the registry the source of the
 * target's environment: the first build must resolve exactly what was sent.
 */
async function storeCreateSettings(
  db: Database,
  input: {
    target: DeployTargetRow;
    rowId: string | undefined;
    settings: SettingsValues;
    caller: PlatformCaller;
  },
): Promise<DeployTargetRow> {
  const { target, rowId, settings, caller } = input;
  if (rowId === undefined) {
    throw new NotFoundError(
      "The site has no registry row to store settings on",
      "RESOURCE_NOT_FOUND",
    );
  }
  await db
    .update(rmResources)
    .set({ backingType: SITE_BACKING, backingId: target.id })
    .where(eq(rmResources.id, rowId));
  await writeSiteSettings(db, target.id, settings, caller);
  const [updated] = await db
    .update(deployTargets)
    .set({ settingsSource: "platform", updatedAt: new Date() })
    .where(eq(deployTargets.id, target.id))
    .returning();
  return updated ?? target;
}

/**
 * A target resolving its environment from the registry refuses at deploy what
 * it cannot resolve, so the write refuses it first. A legacy target keeps its
 * settings document as a plan only: nothing reads it until the target flips.
 * Without a `site`, resource references and templates are refused outright.
 */
export async function assertResolvable(
  executor: Executor,
  values: SettingsValues,
  site?: ReferenceSite,
): Promise<void> {
  const unresolvable: string[] = [];
  const wanted = new Map<string, string[]>();
  for (const [key, value] of Object.entries(values)) {
    for (const reference of settingReferences(value)) {
      if (reference.kind === "vault") {
        const secrets = wanted.get(reference.vault) ?? [];
        secrets.push(reference.secret);
        wanted.set(reference.vault, secrets);
        continue;
      }
      const resource = site
        ? await findReferencedResource(executor, site, reference.resource)
        : null;
      if (
        !resource ||
        !resourceHasProperty(resource.kind, reference.property)
      ) {
        unresolvable.push(key);
        break;
      }
    }
  }
  if (unresolvable.length > 0) {
    throw new ValidationError(
      site
        ? `Resource references cannot be resolved for: ${unresolvable.join(", ")}`
        : `Settings of kind resource or template are not resolvable yet: ${unresolvable.join(", ")}`,
      "SETTING_UNRESOLVABLE",
    );
  }
  if (wanted.size === 0) return;
  const found = await executor
    .select({ vault: kvVaults.name, secret: kvSecrets.name })
    .from(kvSecrets)
    .innerJoin(kvVaults, eq(kvSecrets.vaultId, kvVaults.id))
    .where(
      and(
        inArray(kvVaults.name, [...wanted.keys()]),
        isNull(kvSecrets.deletedAt),
      ),
    );
  const existing = new Set(found.map((row) => `${row.vault}/${row.secret}`));
  const missing = [...wanted].flatMap(([vault, secrets]) =>
    secrets
      .filter((secret) => !existing.has(`${vault}/${secret}`))
      .map((secret) => `${vault}/${secret}`),
  );
  if (missing.length > 0) {
    throw new ValidationError(
      `Vault secrets do not exist: ${missing.join(", ")}`,
      "VAULT_SECRET_NOT_FOUND",
    );
  }
}

function settingsInUse(): ConflictError {
  return new ConflictError(
    "This site resolves its environment from these settings; switch it back to legacy first",
    "SETTINGS_IN_USE",
  );
}

/** Documents beside `default` belong to a slot the site has. */
async function assertSlotExists(
  executor: Executor,
  targetId: string,
  name: string,
): Promise<void> {
  if ([SITE_SETTINGS_NAME, "production", "preview"].includes(name)) return;
  const [environment] = await executor
    .select({ id: deployEnvironments.id })
    .from(deployEnvironments)
    .where(
      and(
        eq(deployEnvironments.targetId, targetId),
        eq(deployEnvironments.name, name),
      ),
    )
    .limit(1);
  if (!environment) {
    throw new ValidationError(
      `Settings documents are ${SITE_SETTINGS_NAME}, production, preview or an environment of the site`,
      "WRITE_NOT_SUPPORTED",
    );
  }
}

const settingsHandler: TypeHandler = {
  validate(request: ProviderRequest): ProviderState | null {
    if (request.verb === "delete" || request.verb === "purge") return null;
    const provided = request.properties ?? {};
    rejectUnknownKeys(provided, ["values"]);
    const values = provided.values ?? request.current?.properties.values ?? {};
    return {
      properties: parseProperties(settingsProperties, { values }),
      tags: request.tags ?? request.current?.tags ?? {},
    };
  },

  async plan(
    executor: Executor,
    request: ProviderRequest,
    desired: ProviderState | null,
  ): Promise<ProviderPlan> {
    const { target, groupId } = await siteTarget(executor, request.id);
    if (request.verb === "delete" || request.verb === "purge") {
      if (
        target.settingsSource === "platform" &&
        lastNameOf(request.id) === SITE_SETTINGS_NAME
      ) {
        throw settingsInUse();
      }
      return { execution: "sync", confirmation: false, retentionDays: null };
    }
    await assertSlotExists(executor, target.id, lastNameOf(request.id));
    if (target.settingsSource === "platform" && desired) {
      await assertResolvable(
        executor,
        settingsProperties.parse(desired.properties).values,
        { groupId, targetId: target.id },
      );
    }
    return { execution: "sync", confirmation: false, retentionDays: null };
  },

  async apply(context: ProviderContext, step: ApplyStep): Promise<ApplyResult> {
    const { db } = context;
    const { siteRowId, groupId, target } = await siteTarget(db, step.id);
    if (step.action === "delete") {
      const documentId = step.current?.rowId;
      await db.transaction(async (tx) => {
        await lockSiteSettings(tx, target.id);
        // Planned in an earlier transaction: the source may have switched since.
        const [current] = await tx
          .select({ settingsSource: deployTargets.settingsSource })
          .from(deployTargets)
          .where(eq(deployTargets.id, target.id));
        if (
          current?.settingsSource === "platform" &&
          lastNameOf(step.id) === SITE_SETTINGS_NAME
        ) {
          throw settingsInUse();
        }
        // Removed under the lock, so no switch can compare a document that is
        // about to disappear.
        if (documentId !== undefined) {
          await tx.delete(rmResources).where(eq(rmResources.id, documentId));
        }
        await syncSettingReferences(
          tx,
          { id: siteRowId, groupId },
          target.id,
          context.caller,
        );
      });
      return { backing: null };
    }
    if (step.desired) {
      await writeSiteSettings(
        db,
        target.id,
        settingsProperties.parse(step.desired.properties).values,
        context.caller,
        lastNameOf(step.id),
      );
    }
    return { backing: null };
  },

  async readBack(context, step): Promise<ObservedState | null> {
    if (!step.current) return null;
    const [row] = await context.db
      .select({ properties: rmResources.properties })
      .from(rmResources)
      .where(eq(rmResources.id, step.current.rowId))
      .limit(1);
    if (!row) return null;
    return {
      properties: settingsProperties.parse(row.properties),
      physicalName: null,
    };
  },
};

/**
 * Sites, their domains and their settings document apply through the same
 * deploy-target, domain and settings functions the Forge routes use. Slots and
 * deployments are not writable: neither is mirrored into the registry yet, and
 * a deployment's verbs are actions rather than resource writes.
 */
export function createWebProvider(deps: WebProviderDeps): PlatformProvider {
  return dispatchProvider(
    "Deniz.Web",
    {
      "Deniz.Web/sites": siteHandler(deps),
      "Deniz.Web/sites/domains": domainHandler(deps),
      "Deniz.Web/sites/settings": settingsHandler,
    },
    {
      "Deniz.Web/sites/slots":
        "environments are not mirrored into the registry; use the Forge routes",
      "Deniz.Web/sites/deployments":
        "deployments are history; redeploy, rollback, promote and cancel are Forge actions",
    },
  );
}
