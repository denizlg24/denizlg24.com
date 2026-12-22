import type { Metadata } from "next";
import { Suspense } from "react";
import { GroupActivity } from "./group-activity";

export async function generateMetadata({
  params,
}: PageProps<"/g/[group]/activity">): Promise<Metadata> {
  const { group } = await params;
  return { title: `${group} activity` };
}

export default async function GroupActivityPage({
  params,
}: PageProps<"/g/[group]/activity">) {
  const { group } = await params;
  return (
    <Suspense>
      <GroupActivity group={group} />
    </Suspense>
  );
}
