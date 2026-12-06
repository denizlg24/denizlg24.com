import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import { isOpenDeployment } from "./feeds";

export type DeploymentAction = "redeploy" | "promote" | "rollback" | "cancel";

export interface ActionSubject {
  status: DeploymentStatus;
  kind: DeploymentKind;
}

/**
 * What a deployment can be asked to do, in the order the header shows it,
 * gated on the states the API accepts so no button exists only to 409:
 * an open run can only be cancelled; a finished one can be redeployed (same
 * commit, same kind); a ready non-production one promoted; a superseded
 * production one rolled back to (a fresh production build of its commit).
 */
export function deploymentActions(subject: ActionSubject): DeploymentAction[] {
  if (isOpenDeployment(subject.status)) return ["cancel"];
  const actions: DeploymentAction[] = ["redeploy"];
  if (subject.status === "ready" && subject.kind !== "production") {
    actions.push("promote");
  }
  if (subject.kind === "production" && subject.status === "superseded") {
    actions.push("rollback");
  }
  return actions;
}

/** Actions that change what production serves or kill work ask for the sha typed back. */
export function isDestructiveAction(action: DeploymentAction): boolean {
  return action !== "redeploy";
}

export const ACTION_LABEL: Record<DeploymentAction, string> = {
  redeploy: "Redeploy",
  promote: "Promote",
  rollback: "Rollback",
  cancel: "Cancel",
};

/** Whether a deployment still has a container whose logs and shell can be reached. */
export function hasRuntime(deployment: {
  status: DeploymentStatus;
  containerId: string | null;
  stoppedAt: string | null;
}): boolean {
  return (
    deployment.status === "ready" &&
    deployment.containerId !== null &&
    deployment.stoppedAt === null
  );
}
