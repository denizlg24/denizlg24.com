import type { Metadata } from "next";
import { NewMaintenance } from "@/components/admin/maintenance";
import { loadServices, signedIn } from "@/lib/admin-data";

export const metadata: Metadata = { title: "Schedule maintenance" };

export default async function NewMaintenancePage() {
  if (!(await signedIn())) return null;
  return <NewMaintenance services={await loadServices()} />;
}
