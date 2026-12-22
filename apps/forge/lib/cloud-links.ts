import type { DeploymentFeedItem } from "@repo/schemas/platform";
import { CLOUD_URL } from "./env";

/** The resource console's page for a deployment, under its site. */
export function cloudDeploymentHref(
  deployment: Pick<DeploymentFeedItem, "group" | "site" | "id">,
): string {
  return `${CLOUD_URL}/g/${encodeURIComponent(deployment.group)}/Deniz.Web/sites/${encodeURIComponent(deployment.site)}/deployments/${encodeURIComponent(deployment.id)}`;
}
