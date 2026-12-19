import type { Metadata } from "next";
import { OverviewView } from "@/components/admin/overview";
import {
  loadAudit,
  loadBackups,
  loadMaintenance,
  loadOpenIncidents,
  loadServices,
  loadSnapshotMeta,
  signedIn,
} from "@/lib/admin-data";

export const metadata: Metadata = { title: "Overview" };

export default async function OverviewPage() {
  if (!(await signedIn())) return null;
  const [services, incidents, backups, audit, snapshot, maintenance] =
    await Promise.all([
      loadServices(),
      loadOpenIncidents(),
      loadBackups(),
      loadAudit(8),
      loadSnapshotMeta(),
      loadMaintenance(),
    ]);
  return (
    <OverviewView
      services={services}
      incidents={incidents}
      backups={backups}
      audit={audit}
      collectedAt={snapshot.at}
      warnings={snapshot.warnings}
      activeMaintenance={
        maintenance.filter((window) => window.state === "active").length
      }
    />
  );
}
