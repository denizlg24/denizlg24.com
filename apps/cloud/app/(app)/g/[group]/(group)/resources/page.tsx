import type { Metadata } from "next";
import { Suspense } from "react";
import { GroupView } from "../group-view";

export async function generateMetadata({
  params,
}: PageProps<"/g/[group]/resources">): Promise<Metadata> {
  const { group } = await params;
  return { title: `${group} resources` };
}

export default async function GroupResourcesPage({
  params,
}: PageProps<"/g/[group]/resources">) {
  const { group } = await params;
  return (
    <Suspense>
      <GroupView group={group} />
    </Suspense>
  );
}
