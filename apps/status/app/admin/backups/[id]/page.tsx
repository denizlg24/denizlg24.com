import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackupRecord } from "@/components/admin/backups";
import {
  loadBackupRuns,
  loadBackups,
  loadCommands,
  signedIn,
} from "@/lib/admin-data";
import { routeId } from "@/lib/admin-rows";

export const metadata: Metadata = { title: "Backup" };

export default async function BackupPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  const backup = (await loadBackups()).find((entry) => entry.id === id);
  if (!backup) notFound();
  const [runs, commands] = await Promise.all([
    loadBackupRuns(id),
    backup.provider === "dr" && backup.profile && backup.job
      ? loadCommands({ profile: backup.profile, job: backup.job })
      : Promise.resolve([]),
  ]);
  return <BackupRecord backup={backup} runs={runs} commands={commands} />;
}
