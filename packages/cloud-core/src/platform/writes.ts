import {
  formatGroupId,
  formatResourceId,
  isChildResourceType,
  type Operation,
  type ParsedResourceId,
  PLATFORM_GROUP,
  type PlatformCaller,
  type PlatformErrorDetail,
  type PropertiesInput,
  parseEtag,
  type Resource,
  type ResourceGroup,
  type ResourceType,
  type SettingsInput,
  type Tags,
} from "@repo/schemas/platform";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import type { Database } from "../db";
import {
  type RmResourceGroupRow,
  type RmResourceRow,
  rmResourceGroups,
  rmResources,
} from "../db/platform-schema";
import {
  CloudCoreError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../errors";
import { recordActivity } from "./activity";
import { stableJson } from "./backfill-diff";
import type { Executor } from "./executor";
import { assertNotLocked } from "./locks";
import {
  createOperation,
  getOperation,
  markOperationRunning,
  settleOperation,
} from "./operations";
import type {
  ApplyAction,
  PlatformProvider,
  ProviderContext,
  ProviderCurrent,
  ProviderPlan,
  ProviderRegistry,
  ProviderRequest,
  ProviderState,
  ProviderVerb,
} from "./provider";
import { findGroupRow, getGroup, getResource } from "./registry";

export type Scheduler = (task: () => Promise<void>) => void;

export interface WriteContext {
  db: Database;
  providers: ProviderRegistry;
  /** Runs an accepted asynchronous operation; defaults to the API process. */
  schedule?: Scheduler;
}

const runInBackground: Scheduler = (task) => {
  void task().catch((error: unknown) => {
    console.error("[platform] operation task crashed", error);
  });
};

export interface WriteInput {
  verb: ProviderVerb | "recover";
  id: ParsedResourceId;
  caller: PlatformCaller;
  /** `If-Match`; PATCH requires it, `*` matches anything that exists. */
  ifMatch?: string | null;
  /** `If-None-Match: *` makes a PUT refuse to replace. */
  ifNoneMatch?: string | null;
  confirm?: string;
  properties?: PropertiesInput;
  tags?: Tags;
  /** A site create only: written before the first deployment is queued. */
  settings?: SettingsInput;
}

export type WriteOutcome =
  | { kind: "completed"; resource: Resource; created: boolean }
  | { kind: "unchanged"; resource: Resource }
  | { kind: "deleted" }
  | { kind: "accepted"; operation: Operation; resource: Resource | null };

const TRANSITIONAL = new Set(["Creating", "Updating", "Deleting"]);

function lastName(id: ParsedResourceId): string {
  return id.names.at(-1) ?? "";
}

function topType(type: ResourceType): string {
  return type.split("/", 2).join("/");
}

export function providerFor(
  providers: ProviderRegistry,
  type: ResourceType,
): PlatformProvider {
  const provider = providers.forType(type);
  if (!provider) {
    throw new ValidationError(
      `No provider is registered for ${type}`,
      "PROVIDER_NOT_REGISTERED",
    );
  }
  return provider;
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && error.code === "23505") return true;
  return "cause" in error && isUniqueViolation(error.cause);
}

export function checkIfMatch(
  row: { etag: number },
  ifMatch: string | null | undefined,
): void {
  if (ifMatch === undefined || ifMatch === null || ifMatch === "*") return;
  if (parseEtag(ifMatch) !== row.etag) {
    throw new ConflictError("The resource changed", "ETAG_MISMATCH");
  }
}

export function toCurrent(row: RmResourceRow): ProviderCurrent {
  return {
    rowId: row.id,
    properties: row.properties,
    tags: row.tags,
    physicalName: row.physicalName,
    provisioningState: row.provisioningState,
    backing:
      row.backingType !== null && row.backingId !== null
        ? { type: row.backingType, id: row.backingId }
        : null,
    deleted: row.deletedAt !== null,
  };
}

export interface Located {
  group: RmResourceGroupRow;
  row: RmResourceRow | null;
  parent: RmResourceRow | null;
}

/**
 * Finds the row an id names. A child's parent must be live; `deleted` looks
 * for the soft-deleted top-level row instead of the live one.
 */
export async function locateResource(
  executor: Executor,
  id: ParsedResourceId,
  options: { deleted?: boolean; forUpdate?: boolean } = {},
): Promise<Located> {
  const group = await findGroupRow(executor, id.group);
  const [topName, childName] = id.names;
  const isChild = childName !== undefined;
  const deleted = options.deleted === true;

  const topQuery = executor
    .select()
    .from(rmResources)
    .where(
      and(
        eq(rmResources.groupId, group.id),
        eq(rmResources.type, topType(id.type)),
        eq(rmResources.name, topName ?? ""),
        isNull(rmResources.parentId),
        deleted && !isChild
          ? isNotNull(rmResources.deletedAt)
          : isNull(rmResources.deletedAt),
      ),
    )
    .orderBy(desc(rmResources.deletedAt))
    .limit(1);
  const [top] = options.forUpdate
    ? await topQuery.for("update")
    : await topQuery;
  if (!isChild) return { group, row: top ?? null, parent: null };
  if (!top) return { group, row: null, parent: null };

  const childQuery = executor
    .select()
    .from(rmResources)
    .where(
      and(
        eq(rmResources.parentId, top.id),
        eq(rmResources.type, id.type),
        eq(rmResources.name, childName),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  const [child] = options.forUpdate
    ? await childQuery.for("update")
    : await childQuery;
  return { group, row: child ?? null, parent: top };
}

export type ChangeClass = "create" | "modify" | "delete" | "noChange";

export function classifyChange(
  verb: ProviderVerb,
  current: ProviderCurrent | null,
  desired: ProviderState | null,
): ChangeClass {
  if (verb === "delete" || verb === "purge") {
    return current ? "delete" : "noChange";
  }
  if (!current) return "create";
  if (current.provisioningState === "Failed" && current.backing === null) {
    return "create";
  }
  if (
    desired !== null &&
    current.provisioningState === "Succeeded" &&
    stableJson(current.properties) === stableJson(desired.properties) &&
    stableJson(current.tags) === stableJson(desired.tags)
  ) {
    return "noChange";
  }
  return "modify";
}

function assertConfirmed(confirm: string | undefined, name: string): void {
  if (confirm === undefined) {
    throw new ValidationError(
      `Deleting ${name} destroys data: repeat its name as ?confirm=${name}`,
      "CONFIRMATION_REQUIRED",
    );
  }
  if (confirm !== name) {
    throw new ValidationError(
      "confirm does not match the resource name",
      "CONFIRMATION_MISMATCH",
    );
  }
}

export function errorDetail(error: unknown): PlatformErrorDetail {
  if (error instanceof CloudCoreError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: "APPLY_FAILED",
    message: error instanceof Error ? error.message : "The operation failed",
  };
}

function toApplyAction(change: ChangeClass, verb: ProviderVerb): ApplyAction {
  if (verb === "purge") return "purge";
  if (verb === "delete") return "delete";
  return change === "create" ? "create" : "modify";
}

interface Job {
  operationId: string;
  provider: PlatformProvider;
  action: ApplyAction;
  verb: ProviderVerb;
  id: ParsedResourceId;
  caller: PlatformCaller;
  rowId: string;
  beforeEtag: number | null;
  desired: ProviderState | null;
  retentionDays: number | null;
}

function activityAction(job: Job, failed: boolean): string {
  return `${job.id.type}/${job.verb}${failed ? ":failed" : ""}`;
}

async function execute(
  ctx: WriteContext,
  job: Job,
): Promise<{ error: unknown } | null> {
  const { db } = ctx;
  const resourceId = formatResourceId(job.id);
  await markOperationRunning(db, job.operationId);
  try {
    const [row] = await db
      .select()
      .from(rmResources)
      .where(eq(rmResources.id, job.rowId))
      .limit(1);
    if (!row) {
      throw new NotFoundError(
        `Resource ${resourceId} disappeared`,
        "RESOURCE_NOT_FOUND",
      );
    }
    const destructive = job.action === "delete" || job.action === "purge";
    await assertNotLocked(
      db,
      job.id.group,
      job.id,
      destructive ? "delete" : "write",
      row.deletedAt !== null,
    );

    const providerContext: ProviderContext = {
      db,
      caller: job.caller,
      operationId: job.operationId,
    };
    const current = toCurrent(row);
    const applied = await job.provider.apply(providerContext, {
      action: job.action,
      id: job.id,
      current,
      desired: job.desired,
    });
    const backing = applied.backing ?? current.backing;
    const observed =
      job.action === "create" || job.action === "modify"
        ? await job.provider.readBack(providerContext, {
            id: job.id,
            current,
            backing,
          })
        : null;
    if (
      (job.action === "create" || job.action === "modify") &&
      observed === null
    ) {
      throw new NotFoundError(
        `${resourceId} does not exist after it was applied`,
        "RESOURCE_MISSING_AFTER_APPLY",
      );
    }

    await db.transaction(async (tx) => {
      const now = new Date();
      let afterEtag: number | null = null;
      if (observed !== null) {
        const [updated] = await tx
          .update(rmResources)
          .set({
            properties: observed.properties,
            // Providers read back properties only; tags are ours to persist.
            ...(job.desired ? { tags: job.desired.tags } : {}),
            physicalName: row.physicalName ?? observed.physicalName,
            backingType: backing?.type ?? null,
            backingId: backing?.id ?? null,
            provisioningState: "Succeeded",
            provisioningError: null,
            etag: sql`${rmResources.etag} + 1`,
            lastModifiedAt: now,
            lastModifiedBy: job.caller,
          })
          .where(eq(rmResources.id, row.id))
          .returning({ etag: rmResources.etag });
        afterEtag = updated?.etag ?? null;
      } else if (job.action === "delete" && job.retentionDays !== null) {
        const purgeAt = new Date(
          now.getTime() + job.retentionDays * 24 * 60 * 60 * 1000,
        );
        const [updated] = await tx
          .update(rmResources)
          .set({
            deletedAt: now,
            scheduledPurgeAt: purgeAt,
            provisioningState: "Succeeded",
            provisioningError: null,
            etag: sql`${rmResources.etag} + 1`,
            lastModifiedAt: now,
            lastModifiedBy: job.caller,
          })
          .where(eq(rmResources.id, row.id))
          .returning({ etag: rmResources.etag });
        afterEtag = updated?.etag ?? null;
      } else {
        await tx.delete(rmResources).where(eq(rmResources.id, row.id));
      }
      await settleOperation(tx, job.operationId, { status: "Succeeded" });
      await recordActivity(tx, {
        caller: job.caller,
        action: activityAction(job, false),
        resourceId,
        group: job.id.group,
        beforeEtag: job.beforeEtag,
        afterEtag,
        operationId: job.operationId,
      });
    });
    return null;
  } catch (error) {
    const detail = errorDetail(error);
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(rmResources)
        .set({
          provisioningState: "Failed",
          provisioningError: detail,
          etag: sql`${rmResources.etag} + 1`,
          lastModifiedAt: new Date(),
          lastModifiedBy: job.caller,
        })
        .where(eq(rmResources.id, job.rowId))
        .returning({ etag: rmResources.etag });
      await settleOperation(tx, job.operationId, {
        status: "Failed",
        error: detail,
      });
      await recordActivity(tx, {
        caller: job.caller,
        action: activityAction(job, true),
        resourceId,
        group: job.id.group,
        beforeEtag: job.beforeEtag,
        afterEtag: updated?.etag ?? null,
        operationId: job.operationId,
      });
    });
    return { error };
  }
}

type Accepted =
  | { kind: "unchanged"; row: RmResourceRow }
  | { kind: "job"; job: Job; plan: ProviderPlan; row: RmResourceRow };

async function accept(
  ctx: WriteContext,
  provider: PlatformProvider,
  input: WriteInput & { verb: ProviderVerb },
): Promise<Accepted> {
  const { id, verb } = input;
  const destructive = verb === "delete" || verb === "purge";
  return ctx.db.transaction(async (tx) => {
    const located = await locateResource(tx, id, {
      deleted: verb === "purge",
      forUpdate: true,
    });
    const { row } = located;
    const resourceId = formatResourceId(id);

    if (verb !== "put" && !row) {
      throw new NotFoundError(
        `Resource ${resourceId} not found`,
        "RESOURCE_NOT_FOUND",
      );
    }
    if (verb === "patch" && (input.ifMatch ?? null) === null) {
      throw new ValidationError(
        "PATCH needs an If-Match header",
        "IF_MATCH_REQUIRED",
      );
    }
    if (row) {
      if (TRANSITIONAL.has(row.provisioningState)) {
        throw new ConflictError(
          `${resourceId} has an operation in progress`,
          "OPERATION_IN_PROGRESS",
        );
      }
      checkIfMatch(row, input.ifMatch);
      if (verb === "put" && input.ifNoneMatch === "*") {
        throw new ConflictError(`${resourceId} exists`, "RESOURCE_EXISTS");
      }
    } else if (
      input.ifMatch !== undefined &&
      input.ifMatch !== null &&
      input.ifMatch !== "*"
    ) {
      throw new ConflictError("The resource changed", "ETAG_MISMATCH");
    }
    if (!row && isChildResourceType(id.type) && !located.parent) {
      throw new NotFoundError(
        `Parent of ${resourceId} not found`,
        "PARENT_NOT_FOUND",
      );
    }
    if (verb === "purge" && !row?.deletedAt) {
      throw new NotFoundError(
        `No soft-deleted resource ${resourceId}`,
        "RESOURCE_NOT_FOUND",
      );
    }

    const current = row ? toCurrent(row) : null;
    const request: ProviderRequest = {
      verb,
      id,
      current,
      properties: input.properties,
      tags: input.tags,
      settings: input.settings,
    };
    const desired = provider.validate(request);
    const plan = await provider.plan(tx, request, desired);
    const change = classifyChange(verb, current, desired);
    if (change === "noChange" && row) return { kind: "unchanged", row };

    if (destructive && plan.confirmation) {
      assertConfirmed(input.confirm, lastName(id));
    }
    await assertNotLocked(
      tx,
      id.group,
      id,
      destructive ? "delete" : "write",
      verb === "purge",
    );

    const action = toApplyAction(change, verb);
    const transitional =
      plan.execution === "async"
        ? action === "create"
          ? "Creating"
          : action === "modify"
            ? "Updating"
            : "Deleting"
        : null;

    let target: RmResourceRow;
    if (!row) {
      if (!desired) throw new Error("A create needs a desired state");
      const [inserted] = await tx
        .insert(rmResources)
        .values({
          groupId: located.group.id,
          type: id.type,
          name: lastName(id),
          parentId: located.parent?.id ?? null,
          properties: desired.properties,
          tags: desired.tags,
          provisioningState: "Creating",
          createdBy: input.caller,
          lastModifiedBy: input.caller,
        })
        .returning();
      if (!inserted) throw new Error("Failed to save resource");
      target = inserted;
    } else if (transitional !== null || action === "create") {
      const [updated] = await tx
        .update(rmResources)
        .set({
          provisioningState: transitional ?? "Creating",
          provisioningError: null,
          ...(desired
            ? { properties: desired.properties, tags: desired.tags }
            : {}),
        })
        .where(eq(rmResources.id, row.id))
        .returning();
      if (!updated) throw new Error("Failed to save resource");
      target = updated;
    } else {
      target = row;
    }

    const operationId = await createOperation(tx, {
      target: resourceId,
      group: id.group,
      action: `${id.type}/${verb}`,
      caller: input.caller,
    });
    return {
      kind: "job",
      plan,
      row: target,
      job: {
        operationId,
        provider,
        action,
        verb,
        id,
        caller: input.caller,
        rowId: target.id,
        beforeEtag: row ? row.etag : null,
        desired,
        retentionDays: verb === "delete" ? plan.retentionDays : null,
      },
    };
  });
}

/**
 * The generic write: validates through the provider, refuses stale etags and
 * locked scopes, then applies. A provider that plans `async` gets a 202-shaped
 * outcome and the work continues in the background; otherwise the outcome is
 * final.
 */
export async function writeResource(
  ctx: WriteContext,
  input: WriteInput,
): Promise<WriteOutcome> {
  const provider = providerFor(ctx.providers, input.id.type);
  if (input.verb === "recover") return recoverResource(ctx, input);
  if (input.settings !== undefined && input.id.type !== "Deniz.Web/sites") {
    throw new ValidationError(
      `${input.id.type} has no settings to create with`,
      "SETTINGS_NOT_SUPPORTED",
    );
  }

  const verbInput = { ...input, verb: input.verb };
  let accepted: Accepted;
  try {
    accepted = await accept(ctx, provider, verbInput);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(
        `${formatResourceId(input.id)} exists`,
        "RESOURCE_EXISTS",
      );
    }
    throw error;
  }

  if (accepted.kind === "unchanged") {
    return {
      kind: "unchanged",
      resource: await getResource(ctx.db, input.id),
    };
  }

  const { job, plan } = accepted;
  if (plan.execution === "async") {
    (ctx.schedule ?? runInBackground)(async () => {
      await execute(ctx, job);
    });
    return {
      kind: "accepted",
      operation: await getOperation(ctx.db, job.operationId),
      resource: await liveResourceOrNull(ctx.db, input.id),
    };
  }

  const failure = await execute(ctx, job);
  if (failure) throw failure.error;
  if (job.action === "delete" || job.action === "purge") {
    return { kind: "deleted" };
  }
  return {
    kind: "completed",
    resource: await getResource(ctx.db, input.id),
    created: job.action === "create",
  };
}

async function liveResourceOrNull(
  db: Database,
  id: ParsedResourceId,
): Promise<Resource | null> {
  try {
    return await getResource(db, id);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

/** Brings a soft-deleted resource back, provided its name is still free. */
async function recoverResource(
  ctx: WriteContext,
  input: WriteInput,
): Promise<WriteOutcome> {
  const { id } = input;
  const resourceId = formatResourceId(id);
  try {
    await ctx.db.transaction(async (tx) => {
      const { row } = await locateResource(tx, id, {
        deleted: true,
        forUpdate: true,
      });
      if (!row) {
        throw new NotFoundError(
          `No soft-deleted resource ${resourceId}`,
          "RESOURCE_NOT_FOUND",
        );
      }
      checkIfMatch(row, input.ifMatch);
      await assertNotLocked(tx, id.group, id, "write", true);
      const now = new Date();
      const operationId = await createOperation(tx, {
        target: resourceId,
        group: id.group,
        action: `${id.type}/recover`,
        caller: input.caller,
      });
      const [updated] = await tx
        .update(rmResources)
        .set({
          deletedAt: null,
          scheduledPurgeAt: null,
          etag: sql`${rmResources.etag} + 1`,
          lastModifiedAt: now,
          lastModifiedBy: input.caller,
        })
        .where(eq(rmResources.id, row.id))
        .returning({ etag: rmResources.etag });
      await settleOperation(tx, operationId, { status: "Succeeded" });
      await recordActivity(tx, {
        caller: input.caller,
        action: `${id.type}/recover`,
        resourceId,
        group: id.group,
        beforeEtag: row.etag,
        afterEtag: updated?.etag ?? null,
        operationId,
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(
        `${resourceId} was recreated; its name is taken`,
        "RESOURCE_EXISTS",
      );
    }
    throw error;
  }
  return {
    kind: "completed",
    resource: await getResource(ctx.db, id),
    created: false,
  };
}

export interface GroupWriteInput {
  name: string;
  caller: PlatformCaller;
  tags?: Tags;
  ifMatch?: string | null;
  ifNoneMatch?: string | null;
  /** PATCH: the group must exist and the caller must name its etag. */
  requireExisting?: boolean;
}

async function recordGroupOperation(
  tx: Executor,
  input: {
    group: string;
    caller: PlatformCaller;
    verb: string;
    beforeEtag: number | null;
    afterEtag: number | null;
  },
): Promise<void> {
  const operationId = await createOperation(tx, {
    target: formatGroupId(input.group),
    group: input.group,
    action: `groups/${input.verb}`,
    caller: input.caller,
  });
  await settleOperation(tx, operationId, { status: "Succeeded" });
  await recordActivity(tx, {
    caller: input.caller,
    action: `groups/${input.verb}`,
    resourceId: null,
    group: input.group,
    beforeEtag: input.beforeEtag,
    afterEtag: input.afterEtag,
    operationId,
  });
}

/** Create a group or replace its tags. Groups finish inline: there is nothing to provision. */
export async function writeGroup(
  db: Database,
  input: GroupWriteInput,
): Promise<{ group: ResourceGroup; created: boolean }> {
  try {
    const created = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(rmResourceGroups)
        .where(
          and(
            eq(rmResourceGroups.name, input.name),
            isNull(rmResourceGroups.deletedAt),
          ),
        )
        .limit(1)
        .for("update");
      if (!existing) {
        if (input.requireExisting) {
          throw new NotFoundError(
            `Resource group ${input.name} not found`,
            "GROUP_NOT_FOUND",
          );
        }
        if (
          input.ifMatch !== undefined &&
          input.ifMatch !== null &&
          input.ifMatch !== "*"
        ) {
          throw new ConflictError("The resource changed", "ETAG_MISMATCH");
        }
        await tx.insert(rmResourceGroups).values({
          name: input.name,
          tags: input.tags ?? {},
          createdBy: input.caller,
          lastModifiedBy: input.caller,
        });
        await recordGroupOperation(tx, {
          group: input.name,
          caller: input.caller,
          verb: "put",
          beforeEtag: null,
          afterEtag: 1,
        });
        return true;
      }
      if (input.requireExisting && (input.ifMatch ?? null) === null) {
        throw new ValidationError(
          "PATCH needs an If-Match header",
          "IF_MATCH_REQUIRED",
        );
      }
      if (input.ifNoneMatch === "*") {
        throw new ConflictError(`${input.name} exists`, "RESOURCE_EXISTS");
      }
      checkIfMatch(existing, input.ifMatch);
      if (
        input.tags === undefined ||
        stableJson(input.tags) === stableJson(existing.tags)
      ) {
        return false;
      }
      await assertNotLocked(tx, input.name, null, "write");
      await tx
        .update(rmResourceGroups)
        .set({
          tags: input.tags,
          etag: existing.etag + 1,
          lastModifiedAt: new Date(),
          lastModifiedBy: input.caller,
        })
        .where(eq(rmResourceGroups.id, existing.id));
      await recordGroupOperation(tx, {
        group: input.name,
        caller: input.caller,
        verb: input.requireExisting ? "patch" : "put",
        beforeEtag: existing.etag,
        afterEtag: existing.etag + 1,
      });
      return false;
    });
    return { group: await getGroup(db, input.name), created };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(`${input.name} exists`, "RESOURCE_EXISTS");
    }
    throw error;
  }
}

/**
 * Only an empty group can be deleted here: deleting a group's resources is a
 * per-provider act and cascading it belongs to the providers that own them.
 */
export async function deleteGroup(
  db: Database,
  input: { name: string; caller: PlatformCaller; ifMatch?: string | null },
): Promise<void> {
  if (input.name === PLATFORM_GROUP) {
    throw new ConflictError(
      "The platform group cannot be deleted",
      "GROUP_PROTECTED",
    );
  }
  await db.transaction(async (tx) => {
    const [group] = await tx
      .select()
      .from(rmResourceGroups)
      .where(
        and(
          eq(rmResourceGroups.name, input.name),
          isNull(rmResourceGroups.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!group) {
      throw new NotFoundError(
        `Resource group ${input.name} not found`,
        "GROUP_NOT_FOUND",
      );
    }
    checkIfMatch(group, input.ifMatch);
    await assertNotLocked(tx, input.name, null, "delete");
    const [member] = await tx
      .select({ id: rmResources.id })
      .from(rmResources)
      .where(eq(rmResources.groupId, group.id))
      .limit(1);
    if (member) {
      throw new ConflictError(
        `${input.name} still holds resources`,
        "GROUP_NOT_EMPTY",
      );
    }
    await tx
      .update(rmResourceGroups)
      .set({
        deletedAt: new Date(),
        etag: group.etag + 1,
        lastModifiedAt: new Date(),
        lastModifiedBy: input.caller,
      })
      .where(eq(rmResourceGroups.id, group.id));
    await recordGroupOperation(tx, {
      group: input.name,
      caller: input.caller,
      verb: "delete",
      beforeEtag: group.etag,
      afterEtag: null,
    });
  });
}
