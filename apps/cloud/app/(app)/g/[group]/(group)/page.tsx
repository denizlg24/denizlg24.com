import type { Metadata } from "next";
import { GroupDashboard } from "@/components/product/group-dashboard";

export async function generateMetadata({
  params,
}: PageProps<"/g/[group]">): Promise<Metadata> {
  const { group } = await params;
  return { title: group };
}

export default async function GroupPage({ params }: PageProps<"/g/[group]">) {
  const { group } = await params;
  return <GroupDashboard group={group} />;
}
