import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DatasetsView } from "@/components/datasets-view";
import { TableSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { loadDatasets } from "@/lib/datasets";

export const metadata: Metadata = { title: "Datasets" };

async function List() {
  return <DatasetsView datasets={await loadDatasets()} />;
}

export default async function DatasetsPage() {
  if (!(await signedIn())) return null;
  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Datasets"
        actions={
          <Button asChild size="sm">
            <Link href="/datasets/new">
              <Plus />
              New dataset
            </Link>
          </Button>
        }
      />
      <Suspense fallback={<TableSkeleton rows={6} />}>
        <List />
      </Suspense>
    </ConsolePage>
  );
}
