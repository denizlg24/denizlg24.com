import type { Metadata } from "next";
import { SourcesView } from "@/components/admin/sources";
import {
  loadConfig,
  loadServices,
  loadSources,
  signedIn,
} from "@/lib/admin-data";
import { orderedGroups } from "@/lib/config";

export const metadata: Metadata = { title: "Sources" };

export default async function SourcesPage() {
  if (!(await signedIn())) return null;
  const [sources, services, config] = await Promise.all([
    loadSources(),
    loadServices(),
    loadConfig(),
  ]);
  return (
    <SourcesView
      sources={sources}
      services={services}
      groups={orderedGroups(config)}
    />
  );
}
