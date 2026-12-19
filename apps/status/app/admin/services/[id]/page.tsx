import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ServiceOverview } from "@/components/admin/service-record";
import {
  loadMaintenance,
  loadServiceDays,
  loadServiceIncidents,
  loadServices,
  signedIn,
} from "@/lib/admin-data";
import { routeId } from "@/lib/admin-rows";

export const metadata: Metadata = { title: "Service" };

export default async function ServicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  const [services, days, incidents, maintenance] = await Promise.all([
    loadServices(),
    loadServiceDays(id),
    loadServiceIncidents(id),
    loadMaintenance(),
  ]);
  const service = services.find((entry) => entry.id === id);
  if (!service) notFound();
  return (
    <ServiceOverview
      service={service}
      days={days}
      incidents={incidents}
      maintenance={maintenance.filter(
        (window) =>
          window.serviceIds.includes(id) &&
          (window.state === "active" || window.state === "upcoming"),
      )}
    />
  );
}
