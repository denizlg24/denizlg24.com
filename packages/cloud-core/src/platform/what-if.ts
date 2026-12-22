import {
  formatResourceId,
  isChildResourceType,
  type ParsedResourceId,
  type PropertiesInput,
  parseResourceId,
  type Tags,
  type WhatIfChange,
  type WhatIfOperation,
  type WhatIfRequest,
  type WhatIfResult,
} from "@repo/schemas/platform";
import { and, asc, eq, isNull } from "drizzle-orm";

import type { Database } from "../db";
import { rmResources } from "../db/platform-schema";
import { CloudCoreError, NotFoundError, ValidationError } from "../errors";
import { diffStates } from "./diff";
import { findBlockingLock } from "./locks";
import type {
  ProviderPlan,
  ProviderRegistry,
  ProviderRequest,
} from "./provider";
import { findGroupRow, recordSource, resourceIdOf } from "./registry";
import {
  classifyChange,
  errorDetail,
  locateResource,
  providerFor,
  toCurrent,
} from "./writes";

const TRANSITIONAL = new Set(["Creating", "Updating", "Deleting"]);

const INLINE_PLAN: ProviderPlan = {
  execution: "sync",
  confirmation: false,
  retentionDays: null,
};

interface WhatIfContext {
  db: Database;
  providers: ProviderRegistry;
}

async function planOne(
  ctx: WhatIfContext,
  id: ParsedResourceId,
  verb: WhatIfOperation,
  properties: PropertiesInput | undefined,
  tags: Tags | undefined,
): Promise<WhatIfChange> {
  const { db } = ctx;
  const resourceId = formatResourceId(id);
  const provider = providerFor(ctx.providers, id.type);
  const { row, parent } = await locateResource(db, id);
  if (verb === "patch" && !row) {
    throw new NotFoundError(
      `Resource ${resourceId} not found`,
      "RESOURCE_NOT_FOUND",
    );
  }

  const current = row ? toCurrent(row) : null;
  const request: ProviderRequest = { verb, id, current, properties, tags };
  const desired = provider.validate(request);
  const change = classifyChange(verb, current, desired);

  let plan = INLINE_PLAN;
  let blockedBy: WhatIfChange["blockedBy"] = null;
  if (!(verb === "delete" && !row)) {
    try {
      plan = await provider.plan(db, request, desired);
    } catch (error) {
      if (!(error instanceof CloudCoreError)) throw error;
      blockedBy = errorDetail(error);
    }
  }
  if (!blockedBy && !row && isChildResourceType(id.type) && !parent) {
    blockedBy = {
      code: "PARENT_NOT_FOUND",
      message: `Parent of ${resourceId} not found`,
    };
  }
  if (!blockedBy && row && TRANSITIONAL.has(row.provisioningState)) {
    blockedBy = {
      code: "OPERATION_IN_PROGRESS",
      message: `${resourceId} has an operation in progress`,
    };
  }
  if (!blockedBy && change !== "noChange") {
    const lock = await findBlockingLock(
      db,
      id.group,
      id,
      verb === "delete" ? "delete" : "write",
    );
    if (lock) {
      blockedBy = {
        code: "RESOURCE_LOCKED",
        message: `${lock.scope} is locked (${lock.level})`,
      };
    }
  }

  const before = current
    ? { properties: current.properties, tags: current.tags }
    : null;
  const after = change === "delete" ? null : desired;
  const diffs = diffStates(
    before ?? { properties: {}, tags: {} },
    after ?? { properties: {}, tags: {} },
  );
  return {
    resourceId,
    type: id.type,
    change,
    operation: verb,
    before: before && {
      properties: before.properties,
      tags: before.tags,
    },
    after: after && {
      properties: after.properties,
      tags: after.tags,
    },
    diffs: change === "noChange" ? [] : diffs,
    etag: row ? `W/"${row.etag}"` : null,
    execution: plan.execution,
    confirmationRequired: verb === "delete" && plan.confirmation,
    blockedBy,
    ...(plan.warnings?.length ? { warnings: plan.warnings } : {}),
  };
}

function parsedInGroup(id: string, group: string): ParsedResourceId {
  const parsed = parseResourceId(id);
  if (!parsed) {
    throw new ValidationError(
      `Not a resource path: ${id}`,
      "INVALID_RESOURCE_ID",
    );
  }
  if (parsed.group !== group) {
    throw new ValidationError(
      `${id} is not in resource group ${group}`,
      "GROUP_MISMATCH",
    );
  }
  return parsed;
}

/**
 * What a set of writes would do, without doing any of it. Runs the same
 * validate, plan, lock and etag-free classification the write pipeline does,
 * so a plan and its apply cannot disagree.
 */
export async function whatIf(
  ctx: WhatIfContext,
  group: string,
  request: WhatIfRequest,
): Promise<WhatIfResult> {
  const { db } = ctx;
  const groupRow = await findGroupRow(db, group);

  const seen = new Set<string>();
  const changes: WhatIfChange[] = [];
  for (const item of request.resources) {
    const id = parsedInGroup(item.id, group);
    const key = formatResourceId(id);
    if (seen.has(key)) {
      throw new ValidationError(`${key} is listed twice`, "DUPLICATE_RESOURCE");
    }
    seen.add(key);
    changes.push(
      await planOne(ctx, id, item.operation, item.properties, item.tags),
    );
  }

  if (request.mode === "complete") {
    const live = await recordSource(db)
      .where(
        and(
          eq(rmResources.groupId, groupRow.id),
          isNull(rmResources.deletedAt),
        ),
      )
      .orderBy(asc(rmResources.type), asc(rmResources.name));
    for (const record of live) {
      const key = resourceIdOf(record);
      if (seen.has(key)) continue;
      const id = parseResourceId(key);
      if (!id) continue;
      changes.push(await planOne(ctx, id, "delete", undefined, undefined));
    }
  }

  const summary = { create: 0, modify: 0, delete: 0, noChange: 0, blocked: 0 };
  for (const change of changes) {
    summary[change.change] += 1;
    if (change.blockedBy) summary.blocked += 1;
  }
  return { changes, summary };
}
