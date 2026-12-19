import type { Metadata } from "next";
import { Observations } from "@/components/admin/service-data";
import { loadSamples, signedIn } from "@/lib/admin-data";
import { routeId } from "@/lib/admin-rows";

export const metadata: Metadata = { title: "Observations" };

export default async function ObservationsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  return <Observations samples={await loadSamples(id)} />;
}
