import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MaintenanceRecord } from "@/components/admin/maintenance";
import {
  loadMaintenanceWindow,
  loadServices,
  signedIn,
} from "@/lib/admin-data";
import { routeId } from "@/lib/admin-rows";

export const metadata: Metadata = { title: "Maintenance window" };

export default async function MaintenanceWindowPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  const [window, services] = await Promise.all([
    loadMaintenanceWindow(id),
    loadServices(),
  ]);
  if (!window) notFound();
  return <MaintenanceRecord window={window} services={services} />;
}
