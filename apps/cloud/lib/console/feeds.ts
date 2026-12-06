import type { DeploymentStatus } from "@repo/schemas/cloud";
import type { DeploymentFeedItem, Operation } from "@repo/schemas/platform";

const OPEN_DEPLOYMENT: readonly DeploymentStatus[] = [
  "queued",
  "building",
  "deploying",
];

export function isOpenDeployment(status: DeploymentStatus): boolean {
  return OPEN_DEPLOYMENT.includes(status);
}

export type DeploymentTone = "good" | "critical" | "busy" | "muted";

export function deploymentTone(status: DeploymentStatus): DeploymentTone {
  if (status === "ready") return "good";
  if (status === "failed") return "critical";
  if (isOpenDeployment(status)) return "busy";
  return "muted";
}

const PULL_REF = /^refs\/pull\/(\d+)\/(?:head|merge)$/;

/**
 * `refs/heads/main` -> `main`, `refs/pull/12/head` -> `#12`; any other ref
 * is shown as given.
 */
export function branchOf(gitRef: string): string {
  if (gitRef.startsWith("refs/heads/")) {
    return gitRef.slice("refs/heads/".length);
  }
  const pull = PULL_REF.exec(gitRef);
  return pull ? `#${pull[1]}` : gitRef;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * How long a deploy took: the recorded build time, else ready minus start,
 * else (still running) now minus start. Null when it never started.
 */
export function deploymentDuration(
  item: DeploymentFeedItem,
  now: number,
): number | null {
  if (item.buildDurationMs !== null) return item.buildDurationMs;
  if (item.startedAt === null) return null;
  const end = item.readyAt
    ? Date.parse(item.readyAt)
    : isOpenDeployment(item.status)
      ? now
      : null;
  return end === null ? null : Math.max(0, end - Date.parse(item.startedAt));
}

export function isOpenOperation(operation: Operation): boolean {
  return operation.status === "Accepted" || operation.status === "Running";
}

/** End minus start, or now minus start while it runs. */
export function operationDuration(operation: Operation, now: number): number {
  const end = operation.endedAt ? Date.parse(operation.endedAt) : now;
  return Math.max(0, end - Date.parse(operation.startedAt));
}

/** Running (and accepted) operations, then finished ones; order kept inside each. */
export function splitOperations(operations: readonly Operation[]): {
  running: Operation[];
  finished: Operation[];
} {
  return {
    running: operations.filter(isOpenOperation),
    finished: operations.filter((operation) => !isOpenOperation(operation)),
  };
}
