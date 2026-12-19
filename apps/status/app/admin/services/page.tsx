import type { Metadata } from "next";
import { ServicesView } from "@/components/admin/services";
import { loadServices, signedIn } from "@/lib/admin-data";

export const metadata: Metadata = { title: "Services" };

export default async function ServicesPage() {
  if (!(await signedIn())) return null;
  return <ServicesView services={await loadServices()} />;
}
