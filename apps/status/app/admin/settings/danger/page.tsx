import type { Metadata } from "next";
import { DangerZone } from "@/components/admin/settings";
import { loadHistoryCounts, signedIn } from "@/lib/admin-data";
import { RESET_PHRASE } from "@/lib/input";

export const metadata: Metadata = { title: "Danger zone" };

export default async function DangerPage() {
  if (!(await signedIn())) return null;
  return (
    <DangerZone counts={await loadHistoryCounts()} phrase={RESET_PHRASE} />
  );
}
