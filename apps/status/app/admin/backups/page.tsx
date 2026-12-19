import type { Metadata } from "next";
import { BackupsView } from "@/components/admin/backups";
import { loadBackups, loadCommands, signedIn } from "@/lib/admin-data";

export const metadata: Metadata = { title: "Backups" };

export default async function BackupsPage() {
  if (!(await signedIn())) return null;
  const [backups, commands] = await Promise.all([
    loadBackups(),
    loadCommands(),
  ]);
  return <BackupsView backups={backups} commands={commands} />;
}
