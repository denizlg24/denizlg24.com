import type { Metadata } from "next";
import { GroupsSettings } from "@/components/admin/settings";
import { loadConfig, loadServices, signedIn } from "@/lib/admin-data";
import { groups as catalogGroups } from "@/lib/catalog";
import { orderedGroups } from "@/lib/config";

export const metadata: Metadata = { title: "Groups" };

export default async function GroupsPage() {
  if (!(await signedIn())) return null;
  const [config, services] = await Promise.all([loadConfig(), loadServices()]);
  return (
    <GroupsSettings
      groups={orderedGroups(config)}
      fixed={catalogGroups}
      services={services}
    />
  );
}
