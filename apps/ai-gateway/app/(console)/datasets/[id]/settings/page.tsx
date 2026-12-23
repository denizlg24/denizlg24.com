import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DatasetSettings } from "@/components/dataset-parts";
import { signedIn } from "@/lib/auth";
import { loadDatasets } from "@/lib/datasets";

export const metadata: Metadata = { title: "Dataset settings" };

export default async function DatasetSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  const datasets = await loadDatasets();
  const dataset = datasets.find((entry) => entry.id === id);
  if (!dataset) notFound();
  return (
    <DatasetSettings
      dataset={dataset}
      names={datasets
        .filter((other) => other.id !== id)
        .map((other) => other.name)}
    />
  );
}
