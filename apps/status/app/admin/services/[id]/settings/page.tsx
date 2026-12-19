import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ServiceSettings } from "@/components/admin/service-record";
import { loadConfig, loadServices, signedIn } from "@/lib/admin-data";
import { routeId } from "@/lib/admin-rows";
import { orderedGroups } from "@/lib/config";

export const metadata: Metadata = { title: "Service settings" };

export default async function ServiceSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  const [services, config] = await Promise.all([loadServices(), loadConfig()]);
  const service = services.find((entry) => entry.id === id);
  if (!service) notFound();
  const peers = services.filter((entry) => entry.group === service.group);
  return (
    <ServiceSettings
      service={service}
      groups={orderedGroups(config)}
      position={{
        index: peers.findIndex((entry) => entry.id === id),
        of: peers.length,
      }}
    />
  );
}
