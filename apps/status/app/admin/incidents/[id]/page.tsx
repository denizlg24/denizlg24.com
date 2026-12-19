import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IncidentRecord } from "@/components/admin/incident-record";
import { loadIncident, loadServices, signedIn } from "@/lib/admin-data";
import { escalationConfigured } from "@/lib/admin-ops";
import { routeId } from "@/lib/admin-rows";

export const metadata: Metadata = { title: "Incident" };

export default async function IncidentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  const [incident, services] = await Promise.all([
    loadIncident(id),
    loadServices(),
  ]);
  if (!incident) notFound();
  return (
    <IncidentRecord
      incident={incident}
      services={services}
      escalation={escalationConfigured()}
    />
  );
}
