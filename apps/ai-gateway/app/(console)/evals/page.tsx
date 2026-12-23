import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { EvalsView } from "@/components/evals-view";
import { PageRefresh } from "@/components/page-refresh";
import { TableSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { loadRuns } from "@/lib/evals";
import { isLive } from "@/lib/labels";

export const metadata: Metadata = { title: "Evals" };

async function List() {
  const runs = await loadRuns();
  return (
    <>
      <PageRefresh
        every={3_000}
        enabled={runs.some((run) => isLive(run.status))}
      />
      <EvalsView runs={runs} />
    </>
  );
}

export default async function EvalsPage() {
  if (!(await signedIn())) return null;
  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Evals"
        actions={
          <Button asChild size="sm">
            <Link href="/evals/new">
              <Plus />
              New eval
            </Link>
          </Button>
        }
      />
      <Suspense fallback={<TableSkeleton rows={8} />}>
        <List />
      </Suspense>
    </ConsolePage>
  );
}
