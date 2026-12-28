import type { Metadata } from "next";

import { Alerts } from "@/components/alerts";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Alerts" };

export default async function AlertsPage() {
  await pageMember("/alerts");
  return <Alerts />;
}
