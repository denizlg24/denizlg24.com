import type { Metadata } from "next";
import { MaintenanceView } from "@/components/admin/maintenance";
import { loadMaintenance, loadServices, signedIn } from "@/lib/admin-data";

export const metadata: Metadata = { title: "Maintenance" };

export default async function MaintenancePage() {
  if (!(await signedIn())) return null;
  const [windows, services] = await Promise.all([
    loadMaintenance(),
    loadServices(),
  ]);
  return <MaintenanceView windows={windows} services={services} />;
}
