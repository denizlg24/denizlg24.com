import {
  type DeploymentFeedItem,
  type Operation,
  parseResourceId,
  type Resource,
} from "@repo/schemas/platform";
import { expiringSecrets } from "./estate";

export type AttentionKind = "failed" | "operation" | "secret";
export type Severity = "critical" | "warning";

export interface AttentionItem {
  key: string;
  kind: AttentionKind;
  severity: Severity;
  /** The resource the row is about; an operation may name a deleted one. */
  resourceId: string;
  name: string;
  group: string | null;
  reason: string;
  /** When it happened, or for a secret when it expires. */
  at: string;
}

const KIND_ORDER: Record<AttentionKind, number> = {
  failed: 0,
  operation: 1,
  secret: 2,
};

const FAILED_OPERATION_WINDOW_MS = 86_400_000;

/**
 * Everything that wants the owner: failed resources, operations that failed
 * in the last day on a resource that is not itself failed (that row already
 * says it), and secrets expired or expiring within 14 days. Critical first,
 * then failed resources, operations, secrets; newest first inside a kind,
 * except secrets, which run soonest expiry first.
 */
export function buildAttention(input: {
  resources: readonly Resource[];
  secrets: readonly Resource[];
  operations: readonly Operation[];
  now: number;
}): AttentionItem[] {
  const items: AttentionItem[] = [];
  const failedIds = new Set<string>();

  for (const resource of input.resources) {
    if (resource.provisioningState !== "Failed") continue;
    failedIds.add(resource.id);
    items.push({
      key: `failed:${resource.id}`,
      kind: "failed",
      severity: "critical",
      resourceId: resource.id,
      name: resource.name,
      group: resource.group,
      reason: resource.provisioningError?.message ?? "Provisioning failed",
      at: resource.systemData.lastModifiedAt,
    });
  }

  for (const operation of input.operations) {
    if (operation.status !== "Failed") continue;
    if (failedIds.has(operation.target)) continue;
    const at = operation.endedAt ?? operation.startedAt;
    if (input.now - Date.parse(at) > FAILED_OPERATION_WINDOW_MS) continue;
    const parsed = parseResourceId(operation.target);
    items.push({
      key: `operation:${operation.id}`,
      kind: "operation",
      severity: "critical",
      resourceId: operation.target,
      name: parsed?.names.join("/") ?? operation.target,
      group: operation.group,
      reason: operation.error?.message ?? "Operation failed",
      at,
    });
  }

  for (const { secret, expiresAt } of expiringSecrets(
    input.secrets,
    input.now,
  )) {
    const expired = Date.parse(expiresAt) <= input.now;
    items.push({
      key: `secret:${secret.id}`,
      kind: "secret",
      severity: expired ? "critical" : "warning",
      resourceId: secret.id,
      name: parseResourceId(secret.id)?.names.join("/") ?? secret.name,
      group: secret.group,
      reason: expired ? "Expired" : "Expires",
      at: expiresAt,
    });
  }

  return items.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    if (a.kind === "secret") return a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
    return a.at < b.at ? 1 : a.at > b.at ? -1 : 0;
  });
}

/**
 * Failed deployments from the last day that are still the newest run of their
 * site and kind: one that a later deployment (of any status) replaced has been
 * dealt with. Input order does not matter; output is newest first.
 */
export function failedDeployments(
  deployments: readonly DeploymentFeedItem[],
  now: number,
): DeploymentFeedItem[] {
  const newest = new Map<string, DeploymentFeedItem>();
  for (const deployment of deployments) {
    const key = `${deployment.siteId}|${deployment.kind}`;
    const seen = newest.get(key);
    if (!seen || deployment.createdAt > seen.createdAt) {
      newest.set(key, deployment);
    }
  }
  return [...newest.values()]
    .filter(
      (deployment) =>
        deployment.status === "failed" &&
        now - Date.parse(deployment.createdAt) <= FAILED_OPERATION_WINDOW_MS,
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export interface DeploymentAttentionItem
  extends Omit<AttentionItem, "kind" | "severity"> {
  kind: "deployment";
  severity: "critical";
  deploymentId: string;
}

export type ConsoleAttentionItem = AttentionItem | DeploymentAttentionItem;

/**
 * `buildAttention`'s rows with `failedDeployments` added as critical
 * `deployment` rows, placed after the failed resources and before everything
 * else; the rest of the order is kept.
 */
export function withDeploymentAttention(
  items: readonly AttentionItem[],
  deployments: readonly DeploymentFeedItem[],
  now: number,
): ConsoleAttentionItem[] {
  const rows: DeploymentAttentionItem[] = failedDeployments(
    deployments,
    now,
  ).map((deployment) => ({
    key: `deployment:${deployment.id}`,
    kind: "deployment",
    severity: "critical",
    resourceId: deployment.siteId,
    name: deployment.site,
    group: deployment.group,
    reason: `Deploy failed · ${deployment.gitSha.slice(0, 7)}`,
    at: deployment.createdAt,
    deploymentId: deployment.id,
  }));
  const split = items.findIndex((item) => item.kind !== "failed");
  const at = split < 0 ? items.length : split;
  return [...items.slice(0, at), ...rows, ...items.slice(at)];
}
