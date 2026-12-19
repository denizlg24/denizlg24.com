import type { Metadata } from "next";
import { IncidentsView } from "@/components/admin/incidents";
import { loadIncidents, loadServices, signedIn } from "@/lib/admin-data";

export const metadata: Metadata = { title: "Incidents" };

export default async function IncidentsPage() {
  if (!(await signedIn())) return null;
  const [incidents, services] = await Promise.all([
    loadIncidents(),
    loadServices(),
  ]);
  return <IncidentsView incidents={incidents} services={services} />;
}
