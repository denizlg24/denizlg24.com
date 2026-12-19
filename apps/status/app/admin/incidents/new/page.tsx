import type { Metadata } from "next";
import { NewIncidentForm } from "@/components/admin/incident-record";
import { loadServices, signedIn } from "@/lib/admin-data";

export const metadata: Metadata = { title: "New incident" };

export default async function NewIncidentPage() {
  if (!(await signedIn())) return null;
  return <NewIncidentForm services={await loadServices()} />;
}
