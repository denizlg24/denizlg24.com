import type { PlatformSiteRef } from "@repo/cloud-core/platform";
import type { NotificationPayload } from "@repo/schemas/cloud";

export interface DeploymentOutcome {
  id: string;
  kind: string;
  status: string;
  gitRef: string;
  gitSha: string;
  hostname: string;
  error: string | null;
}

/**
 * The notification for a deployment's terminal transition on a platform site:
 * any failure, or a production deployment reaching healthy. Anything else, a
 * preview going live for one, is not worth a message.
 */
export function platformDeploymentNotification(
  deployment: DeploymentOutcome,
  site: PlatformSiteRef,
  consoleBaseUrl: string,
): NotificationPayload | null {
  const failed = deployment.status === "failed";
  const livedInProduction =
    deployment.status === "ready" && deployment.kind === "production";
  if (!failed && !livedInProduction) return null;
  const base = consoleBaseUrl.replace(/\/$/, "");
  return {
    type: failed ? "deployment_failed" : "production_deployed",
    severity: failed ? "error" : "info",
    subjectKey: deployment.id,
    title: failed
      ? `${site.name} deployment failed`
      : `${site.name} deployed to production`,
    message: failed
      ? (deployment.error ?? "The deployment failed").slice(0, 4_000)
      : `${deployment.gitSha.slice(0, 7)} on ${deployment.gitRef} is live`,
    url: `${base}/g/${site.group}/Deniz.Web/sites/${site.name}/deployments/${deployment.id}`,
    details: {
      resourceId: site.resourceId,
      deploymentId: deployment.id,
      kind: deployment.kind,
      ref: deployment.gitRef,
      sha: deployment.gitSha.slice(0, 7),
      hostname: deployment.hostname,
    },
  };
}
