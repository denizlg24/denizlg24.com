import {
  isDeployRuntimeVersion,
  type UpdateDeployTargetInput,
} from "@repo/schemas/cloud";
import { and, eq, ne } from "drizzle-orm";
import type { Database } from "../db";
import { type DeployTargetRow, deployTargets } from "../db/schema";
import { ConflictError, ValidationError } from "../errors";
import { lockSiteSettings } from "../platform/settings";
import { isPostgresErrorCode } from "../services/database-errors";

export type DeployTargetShape = Pick<
  DeployTargetRow,
  "memoryReservationMb" | "memoryLimitMb" | "runtime" | "runtimeVersion"
>;

/**
 * The cross-field rules zod cannot see on a partial patch. Exported so the
 * platform provider refuses at validation instead of failing at apply.
 */
export function assertDeployTargetShape(shape: DeployTargetShape): void {
  if (
    shape.memoryLimitMb !== null &&
    shape.memoryLimitMb < shape.memoryReservationMb
  ) {
    throw new ValidationError(
      "Memory ceiling must be at least the reservation",
      "INVALID_MEMORY_LIMIT",
    );
  }
  // Zod checks the version against both lists; only here is it known which
  // runtime it has to belong to. A patch that moves the runtime and leaves
  // the version behind is rejected rather than half-applied — the resolver
  // would fall back to a default and the form would then show a version
  // nobody chose.
  if (
    shape.runtime !== null &&
    shape.runtimeVersion !== null &&
    !isDeployRuntimeVersion(shape.runtime, shape.runtimeVersion)
  ) {
    throw new ValidationError(
      `${shape.runtimeVersion} is not a ${shape.runtime} version`,
      "INVALID_RUNTIME_VERSION",
    );
  }
}

/**
 * Applies a deploy target patch: the memory, runtime and name rules that the
 * Forge route and the platform `Deniz.Web/sites` provider both answer to.
 */
export async function updateDeployTarget(
  db: Database,
  target: DeployTargetRow,
  patch: UpdateDeployTargetInput,
): Promise<DeployTargetRow> {
  assertDeployTargetShape({
    memoryReservationMb:
      patch.memoryReservationMb ?? target.memoryReservationMb,
    memoryLimitMb:
      patch.memoryLimitMb === undefined
        ? target.memoryLimitMb
        : patch.memoryLimitMb,
    runtime:
      patch.runtime === undefined ? target.runtime : (patch.runtime ?? null),
    runtimeVersion:
      patch.runtimeVersion === undefined
        ? target.runtimeVersion
        : (patch.runtimeVersion ?? null),
  });
  if (patch.name && patch.name !== target.name) {
    const sibling = await db.query.deployTargets.findFirst({
      where: and(
        eq(deployTargets.projectId, target.projectId),
        eq(deployTargets.name, patch.name),
        ne(deployTargets.id, target.id),
      ),
    });
    if (sibling) {
      throw new ConflictError(
        `A deployment named ${patch.name} already exists in this project`,
        "DEPLOY_TARGET_NAME_TAKEN",
      );
    }
  }
  const { cpuLimit, ...input } = patch;
  try {
    const [updated] = await db.transaction(async (tx) => {
      // A settings source switch classifies the preview slot by this column.
      if (input.previewDeploys !== undefined) {
        await lockSiteSettings(tx, target.id);
      }
      return tx
        .update(deployTargets)
        .set({
          ...input,
          ...(cpuLimit === undefined ? {} : { cpuLimit: cpuLimit.toFixed(2) }),
          updatedAt: new Date(),
        })
        .where(eq(deployTargets.id, target.id))
        .returning();
    });
    return updated ?? target;
  } catch (error) {
    // The preflight gives the usual request a useful response; the unique
    // index closes the race between two simultaneous renames.
    if (patch.name && isPostgresErrorCode(error, "23505")) {
      throw new ConflictError(
        `A deployment named ${patch.name} already exists in this project`,
        "DEPLOY_TARGET_NAME_TAKEN",
      );
    }
    throw error;
  }
}
