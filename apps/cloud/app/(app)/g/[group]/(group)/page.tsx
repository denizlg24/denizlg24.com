import type { Metadata } from "next";
import { Suspense } from "react";
import { GroupView } from "./group-view";

export async function generateMetadata({
  params,
}: PageProps<"/g/[group]">): Promise<Metadata> {
  const { group } = await params;
  return { title: group };
}

export default async function GroupPage({ params }: PageProps<"/g/[group]">) {
  const { group } = await params;
  return (
    <Suspense>
      <GroupView group={group} />
    </Suspense>
  );
}
