import type { Metadata } from "next";
import { AuditView } from "@/components/admin/audit";
import { loadAudit, signedIn } from "@/lib/admin-data";

export const metadata: Metadata = { title: "Audit" };

export default async function AuditPage() {
  if (!(await signedIn())) return null;
  return <AuditView entries={await loadAudit()} />;
}
