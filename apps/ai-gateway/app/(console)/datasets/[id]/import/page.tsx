import type { Metadata } from "next";
import { DatasetImport } from "@/components/dataset-parts";
import { FreshForm } from "@/components/fresh-form";
import { signedIn } from "@/lib/auth";

export const metadata: Metadata = { title: "Import items" };

export default async function DatasetImportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  return (
    <FreshForm>
      <DatasetImport datasetId={id} />
    </FreshForm>
  );
}
