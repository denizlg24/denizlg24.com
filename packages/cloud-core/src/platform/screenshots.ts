import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import type { ParsedResourceId } from "@repo/schemas/platform";
import { and, desc, eq, sql } from "drizzle-orm";

import type { Database } from "../db";
import { deployDeploymentScreenshots, deployments } from "../db/schema";
import { NotFoundError } from "../errors";
import { siteTargetId } from "./site-runtime";

export interface StoredScreenshot {
  deploymentId: string;
  contentType: string;
  bytes: Uint8Array;
  width: number;
  height: number;
  capturedAt: Date;
}

export interface CapturableDeployment {
  id: string;
  kind: DeploymentKind;
  status: DeploymentStatus;
  hostname: string;
}

export type ScreenshotInput = Omit<StoredScreenshot, "capturedAt">;

/** A later capture of the same deployment replaces the earlier one. */
export async function saveDeploymentScreenshot(
  db: Database,
  input: ScreenshotInput,
): Promise<StoredScreenshot> {
  const [row] = await db
    .insert(deployDeploymentScreenshots)
    .values(input)
    .onConflictDoUpdate({
      target: deployDeploymentScreenshots.deploymentId,
      set: {
        contentType: input.contentType,
        bytes: input.bytes,
        width: input.width,
        height: input.height,
        capturedAt: sql`now()`,
      },
    })
    .returning();
  if (!row) throw new Error("screenshot upsert returned no row");
  return row;
}

/** A deployment of another site is the same 404 as one that does not exist. */
export async function loadCapturableDeployment(
  db: Database,
  siteId: ParsedResourceId,
  deploymentId: string,
): Promise<CapturableDeployment> {
  const targetId = await siteTargetId(db, siteId);
  const [row] = await db
    .select({
      id: deployments.id,
      kind: deployments.kind,
      status: deployments.status,
      hostname: deployments.hostname,
    })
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
  return row;
}

export async function getSiteDeploymentScreenshot(
  db: Database,
  siteId: ParsedResourceId,
  deploymentId: string,
): Promise<StoredScreenshot> {
  const deployment = await loadCapturableDeployment(db, siteId, deploymentId);
  return screenshotOf(db, deployment.id);
}

/** The newest ready production deployment's: what the site is serving now. */
export async function getSiteProductionScreenshot(
  db: Database,
  siteId: ParsedResourceId,
): Promise<StoredScreenshot> {
  const targetId = await siteTargetId(db, siteId);
  const [current] = await db
    .select({ id: deployments.id })
    .from(deployments)
    .where(
      and(
        eq(deployments.targetId, targetId),
        eq(deployments.kind, "production"),
        eq(deployments.status, "ready"),
      ),
    )
    .orderBy(
      sql`${deployments.readyAt} desc nulls last`,
      desc(deployments.createdAt),
    )
    .limit(1);
  if (!current) {
    throw new NotFoundError(
      "The site has no ready production deployment",
      "SCREENSHOT_NOT_FOUND",
    );
  }
  return screenshotOf(db, current.id);
}

async function screenshotOf(
  db: Database,
  deploymentId: string,
): Promise<StoredScreenshot> {
  const [row] = await db
    .select()
    .from(deployDeploymentScreenshots)
    .where(eq(deployDeploymentScreenshots.deploymentId, deploymentId))
    .limit(1);
  if (!row) {
    throw new NotFoundError(
      "This deployment has no screenshot",
      "SCREENSHOT_NOT_FOUND",
    );
  }
  return row;
}
