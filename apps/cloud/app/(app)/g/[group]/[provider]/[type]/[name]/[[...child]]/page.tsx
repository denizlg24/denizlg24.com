import { formatResourceId } from "@repo/schemas/platform";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { resourceIdFromSegments } from "@/lib/console/routes";
import { ResourceView } from "./resource-view";

type Props = PageProps<"/g/[group]/[provider]/[type]/[name]/[[...child]]">;

async function resolve(props: Props) {
  const { group, provider, type, name, child = [] } = await props.params;
  return resourceIdFromSegments(group, [provider, type, name, ...child]);
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const parsed = await resolve(props);
  return { title: parsed?.names.at(-1) ?? "resource" };
}

export default async function ResourcePage(props: Props) {
  const parsed = await resolve(props);
  if (!parsed) notFound();
  return <ResourceView id={formatResourceId(parsed)} />;
}
