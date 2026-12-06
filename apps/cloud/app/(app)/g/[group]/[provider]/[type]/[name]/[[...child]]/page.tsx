import { formatResourceId } from "@repo/schemas/platform";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ResourceFrame } from "@/components/resource/frame";
import { parseResourcePath, resourceTabHref } from "@/lib/console/routes";

type Props = PageProps<"/g/[group]/[provider]/[type]/[name]/[[...child]]">;

async function resolve(props: Props) {
  const { group, provider, type, name, child = [] } = await props.params;
  return parseResourcePath(group, [provider, type, name, ...child]);
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const path = await resolve(props);
  return { title: path?.id.names.at(-1) ?? "resource" };
}

export default async function ResourcePage(props: Props) {
  const path = await resolve(props);
  if (!path) notFound();
  // A site's settings document is the site's Settings tab, not a page of its own.
  if (path.id.type === "Deniz.Web/sites/settings") {
    redirect(
      resourceTabHref(
        {
          group: path.id.group,
          type: "Deniz.Web/sites",
          names: path.id.names.slice(0, 1),
        },
        "settings",
      ) ?? `/g/${path.id.group}`,
    );
  }
  return <ResourceFrame id={formatResourceId(path.id)} tab={path.tab} />;
}
