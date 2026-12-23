import { isTerminalDeploymentStatus } from "@repo/schemas/cloud";
import {
  type DeploymentFailure,
  type DeploymentFailureCode,
  type DeploymentFeedItem,
  type DeploymentFeedQuery,
  deploymentFeedItemSchema,
  formatResourceId,
} from "@repo/schemas/platform";
import { and, desc, eq, isNull, lt, or, type SQL, sql } from "drizzle-orm";

import type { Database } from "../db";
import { rmResourceGroups, rmResources } from "../db/platform-schema";
import {
  type DeploymentRow,
  deployDeploymentScreenshots,
  deployments,
} from "../db/schema";
import { NotFoundError } from "../errors";
import { decodeTimeCursor, encodeTimeCursor } from "./cursor";
import type { Page } from "./registry";

const SITE_TYPE = "Deniz.Web/sites";
const SITE_BACKING = "deploy_target";

// The cursor carries milliseconds; created_at has microseconds.
const createdMillis = sql`date_trunc('milliseconds', ${deployments.createdAt})`;

type FeedRow = Awaited<ReturnType<typeof selectFeedRows>>[number];

function selectFeedRows(
  db: Database,
  conditions: (SQL | undefined)[],
  limit: number,
) {
  return db
    .select({
      deployment: deployments,
      screenshot: sql<boolean>`exists (select 1 from ${deployDeploymentScreenshots} where ${deployDeploymentScreenshots.deploymentId} = ${deployments.id})`,
      site: rmResources.name,
      group: rmResourceGroups.name,
    })
    .from(deployments)
    .innerJoin(
      rmResources,
      and(
        eq(rmResources.backingType, SITE_BACKING),
        eq(rmResources.backingId, sql`${deployments.targetId}::text`),
        eq(rmResources.type, SITE_TYPE),
        isNull(rmResources.deletedAt),
      ),
    )
    .innerJoin(rmResourceGroups, eq(rmResourceGroups.id, rmResources.groupId))
    .where(and(...conditions))
    .orderBy(desc(createdMillis), desc(deployments.id))
    .limit(limit);
}

const FAILURE_MESSAGES: Record<DeploymentFailureCode, string> = {
  health_check_failed: "The container did not pass its health check",
  container_exited: "The container exited before it became healthy",
  out_of_memory: "The container exceeded its memory ceiling",
  target_missing: "The site was deleted before this deployment finished",
  agent_lost: "The agent stopped reporting before the deployment finished",
  cancelled: "The deployment was cancelled",
  superseded: "A newer deployment replaced this one before it was ready",
  deployment_failed: "The deployment failed; its log has the cause",
};

/** Matches the fixed sentences the deploy agent and control plane write. */
function failedCode(error: string | null): DeploymentFailureCode {
  if (error === null) return "deployment_failed";
  if (/^Container exceeded its \d+ MB memory ceiling/.test(error)) {
    return "out_of_memory";
  }
  if (error === "Container exited before it became healthy") {
    return "container_exited";
  }
  if (/^Health check (did not answer|kept answering HTTP)/.test(error)) {
    return "health_check_failed";
  }
  if (error === "The deploy target no longer exists") return "target_missing";
  return "deployment_failed";
}

function failureCode(deployment: DeploymentRow): DeploymentFailureCode | null {
  switch (deployment.status) {
    case "failed":
      return failedCode(deployment.error);
    case "interrupted":
      return "agent_lost";
    case "cancelled":
      return "cancelled";
    case "superseded":
      // A release retired by its successor did not fail.
      return deployment.readyAt === null ? "superseded" : null;
    default:
      return null;
  }
}

function deploymentFailure(
  deployment: DeploymentRow,
): DeploymentFailure | null {
  const code = failureCode(deployment);
  return code === null ? null : { code, message: FAILURE_MESSAGES[code] };
}

function toFeedItem({
  deployment,
  screenshot,
  site,
  group,
}: FeedRow): DeploymentFeedItem {
  return deploymentFeedItemSchema.parse({
    id: deployment.id,
    siteId: formatResourceId({ group, type: SITE_TYPE, names: [site] }),
    site,
    group,
    kind: deployment.kind,
    status: deployment.status,
    phase: deployment.phase,
    terminal: isTerminalDeploymentStatus(deployment.status),
    failure: deploymentFailure(deployment),
    gitRef: deployment.gitRef,
    gitSha: deployment.gitSha,
    gitMessage: deployment.gitMessage,
    hostname: deployment.hostname,
    createdAt: deployment.createdAt.toISOString(),
    startedAt: deployment.startedAt?.toISOString() ?? null,
    readyAt: deployment.readyAt?.toISOString() ?? null,
    buildDurationMs: deployment.buildDurationMs,
    screenshot,
  });
}

/** One feed item; not found when the deployment is unknown or its target has no site. */
export async function getDeploymentFeedItem(
  db: Database,
  id: string,
): Promise<DeploymentFeedItem> {
  const [row] = await selectFeedRows(db, [eq(deployments.id, id)], 1);
  if (!row) {
    throw new NotFoundError(
      `Deployment ${id} not found`,
      "DEPLOYMENT_NOT_FOUND",
    );
  }
  return toFeedItem(row);
}

/**
 * Deploy runs joined to the live site row backed by their target, newest
 * first. A target with no site in the registry has no group to show under,
 * so its runs are left out.
 */
export async function listDeploymentFeed(
  db: Database,
  query: DeploymentFeedQuery,
): Promise<Page<DeploymentFeedItem>> {
  const conditions: (SQL | undefined)[] = [
    query.group ? eq(rmResourceGroups.name, query.group) : undefined,
    query.site ? eq(rmResources.name, query.site) : undefined,
    query.status ? eq(deployments.status, query.status) : undefined,
  ];
  if (query.cursor !== undefined) {
    const { ts, id } = decodeTimeCursor(query.cursor);
    const cursorTs = sql`${ts.toISOString()}::timestamptz`;
    conditions.push(
      or(
        sql`${createdMillis} < ${cursorTs}`,
        and(sql`${createdMillis} = ${cursorTs}`, lt(deployments.id, id)),
      ),
    );
  }

  const rows = await selectFeedRows(db, conditions, query.limit + 1);

  const slice = rows.slice(0, query.limit);
  const last = slice.at(-1);
  return {
    value: slice.map(toFeedItem),
    nextCursor:
      rows.length > query.limit && last
        ? encodeTimeCursor(last.deployment.createdAt, last.deployment.id)
        : null,
  };
}

export interface PlatformSiteRef {
  /** The registry id, `/resourceGroups/{group}/providers/Deniz.Web/sites/{name}`. */
  resourceId: string;
  group: string;
  name: string;
}

/** The live platform site backed by a deploy target; null for a legacy target with none. */
export async function findPlatformSiteForTarget(
  db: Database,
  targetId: string,
): Promise<PlatformSiteRef | null> {
  const [row] = await db
    .select({ site: rmResources.name, group: rmResourceGroups.name })
    .from(rmResources)
    .innerJoin(rmResourceGroups, eq(rmResourceGroups.id, rmResources.groupId))
    .where(
      and(
        eq(rmResources.backingType, SITE_BACKING),
        eq(rmResources.backingId, targetId),
        eq(rmResources.type, SITE_TYPE),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    resourceId: formatResourceId({
      group: row.group,
      type: SITE_TYPE,
      names: [row.site],
    }),
    group: row.group,
    name: row.site,
  };
}
