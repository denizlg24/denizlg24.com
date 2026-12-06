import type { Metadata } from "next";
import { Suspense } from "react";
import { GroupSettings } from "./group-settings";

export async function generateMetadata({
  params,
}: PageProps<"/g/[group]/settings">): Promise<Metadata> {
  const { group } = await params;
  return { title: `${group} settings` };
}

export default async function GroupSettingsPage({
  params,
}: PageProps<"/g/[group]/settings">) {
  const { group } = await params;
  return (
    <Suspense>
      <GroupSettings group={group} />
    </Suspense>
  );
}
