import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import {
  formatResourceId,
  type ParsedResourceId,
} from "@repo/schemas/platform";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";

import type { Database } from "../db";
import { type DeployTargetRow, deployments, deployTargets } from "../db/schema";
import { ConflictError, NotFoundError } from "../errors";
import { locateResource } from "./writes";

const SITE_TYPE = "Deniz.Web/sites";
const SITE_BACKING = "deploy_target";

export interface SiteDeployment {
  id: string;
  targetId: string;
  kind: DeploymentKind;
  status: DeploymentStatus;
  containerId: string | null;
}

export interface SiteRuntimeContainer extends SiteDeployment {
  containerId: string;
}

export async function siteTargetId(
  db: Database,
  siteId: ParsedResourceId,
): Promise<string> {
  const { row } =
    siteId.type === SITE_TYPE ? await locateResource(db, siteId) : {};
  if (!row || row.backingType !== SITE_BACKING || row.backingId === null) {
    throw new NotFoundError(
      `No such site: ${formatResourceId(siteId)}`,
      "SITE_NOT_FOUND",
    );
  }
  return row.backingId;
}

/** The deploy target behind a registered site. */
export async function loadSiteTarget(
  db: Database,
  siteId: ParsedResourceId,
): Promise<DeployTargetRow> {
  const [target] = await db
    .select()
    .from(deployTargets)
    .where(eq(deployTargets.id, await siteTargetId(db, siteId)))
    .limit(1);
  if (!target) {
    throw new NotFoundError(
      `No such site: ${formatResourceId(siteId)}`,
      "SITE_NOT_FOUND",
    );
  }
  return target;
}

function toSiteDeployment(
  row: typeof deployments.$inferSelect,
): SiteDeployment {
  return {
    id: row.id,
    targetId: row.targetId,
    kind: row.kind,
    status: row.status,
    containerId: row.containerId,
  };
}

/**
 * One deployment of a site, whatever its state: the build log outlives the
 * container. A deployment of another site is the same 404 as one that does
 * not exist.
 */
export async function loadSiteDeployment(
  db: Database,
  siteId: ParsedResourceId,
  deploymentId: string,
): Promise<SiteDeployment> {
  const targetId = await siteTargetId(db, siteId);
  const [row] = await db
    .select()
    .from(deployments)
    .where(
      and(eq(deployments.id, deploymentId), eq(deployments.targetId, targetId)),
    )
    .limit(1);
  if (!row) {
    throw new NotFoundError(
      "No such deployment of this site",
      "DEPLOYMENT_NOT_FOUND",
    );
  }
  return toSiteDeployment(row);
}

/**
 * The container a site is serving from: the newest `ready` production
 * deployment that has not been stopped, or, when `deploymentId` is given, that
 * deployment provided it belongs to the site and is still running.
 */
export async function resolveSiteContainer(
  db: Database,
  siteId: ParsedResourceId,
  deploymentId?: string,
): Promise<SiteRuntimeContainer> {
  if (deploymentId !== undefined) {
    await loadSiteDeployment(db, siteId, deploymentId);
  }
  const targetId = await siteTargetId(db, siteId);
  const [row] = await db
    .select()
    .from(deployments)
    .where(
      and(
        eq(deployments.targetId, targetId),
        eq(deployments.status, "ready"),
        isNotNull(deployments.containerId),
        isNull(deployments.stoppedAt),
        deploymentId === undefined
          ? eq(deployments.kind, "production")
          : eq(deployments.id, deploymentId),
      ),
    )
    .orderBy(
      sql`${deployments.readyAt} desc nulls last`,
      desc(deployments.createdAt),
    )
    .limit(1);
  if (!row?.containerId) {
    throw new ConflictError(
      deploymentId === undefined
        ? "The site has no running production container"
        : "That deployment has no running container",
      "NO_RUNNING_CONTAINER",
    );
  }
  return { ...toSiteDeployment(row), containerId: row.containerId };
}
