import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { DatasetForm } from "@/components/dataset-parts";
import { FreshForm } from "@/components/fresh-form";
import { signedIn } from "@/lib/auth";
import { loadDatasets } from "@/lib/datasets";

export const metadata: Metadata = { title: "New dataset" };

export default async function NewDatasetPage() {
  if (!(await signedIn())) return null;
  const datasets = await loadDatasets();
  return (
    <ConsolePage>
      <ConsoleTitle
        crumbs={[{ href: "/datasets", label: "Datasets" }]}
        title="New dataset"
      />
      <FreshForm>
        <DatasetForm names={datasets.map((dataset) => dataset.name)} />
      </FreshForm>
    </ConsolePage>
  );
}
