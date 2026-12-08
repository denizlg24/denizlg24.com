import { formatResourceId } from "@repo/schemas/platform";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { DeploymentPage } from "@/components/deployment/deployment-page";
import { ResourceFrame } from "@/components/resource/frame";
import {
  parseDeploymentPath,
  parseResourcePath,
  resourceTabHref,
} from "@/lib/console/routes";

type Props = PageProps<"/g/[group]/[provider]/[type]/[name]/[[...child]]">;

async function segmentsOf(props: Props) {
  const { group, provider, type, name, child = [] } = await props.params;
  return { group, segments: [provider, type, name, ...child] };
}

async function resolve(props: Props) {
  const { group, segments } = await segmentsOf(props);
  return parseResourcePath(group, segments);
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { group, segments } = await segmentsOf(props);
  const deployment = parseDeploymentPath(group, segments);
  if (deployment) {
    return {
      title: `${deployment.siteId.names[0]} ${deployment.deploymentId.slice(0, 8)}`,
    };
  }
  const path = await resolve(props);
  return { title: path?.id.names.at(-1) ?? "resource" };
}

export default async function ResourcePage(props: Props) {
  const { group, segments } = await segmentsOf(props);
  const deployment = parseDeploymentPath(group, segments);
  if (deployment) {
    return (
      <DeploymentPage
        siteId={formatResourceId(deployment.siteId)}
        deploymentId={deployment.deploymentId}
      />
    );
  }
  const path = await resolve(props);
  if (!path) notFound();
  // A site's settings document is the site's Settings tab, not a page of its own.
  if (path.id.type === "Deniz.Web/sites/settings") {
    const settings = resourceTabHref(
      {
        group: path.id.group,
        type: "Deniz.Web/sites",
        names: path.id.names.slice(0, 1),
      },
      "settings",
    );
    redirect(
      settings ? `${settings}?section=environment` : `/g/${path.id.group}`,
    );
  }
  return <ResourceFrame id={formatResourceId(path.id)} tab={path.tab} />;
}
