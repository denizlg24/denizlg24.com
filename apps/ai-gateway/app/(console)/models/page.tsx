import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ModelsView } from "@/components/models-view";
import { PageRefresh } from "@/components/page-refresh";
import { TableSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { loadGatewayState } from "@/lib/gateway";
import { loadModelActivity, loadModels } from "@/lib/models";

export const metadata: Metadata = { title: "Models" };

async function List() {
  const [models, activity, state] = await Promise.all([
    loadModels(),
    loadModelActivity(),
    loadGatewayState(),
  ]);
  return (
    <ModelsView
      models={models}
      activity={Object.fromEntries(activity)}
      health={Object.fromEntries(
        (state?.models ?? []).map(
          ({ id, healthy, error, running, queued }) =>
            [id, { healthy, error, running, queued }] as const,
        ),
      )}
    />
  );
}

export default async function ModelsPage() {
  if (!(await signedIn())) return null;
  return (
    <ConsolePage className="gap-6">
      <PageRefresh every={10_000} />
      <ConsoleTitle
        title="Models"
        actions={
          <Button asChild size="sm">
            <Link href="/models/new">
              <Plus />
              New model
            </Link>
          </Button>
        }
      />
      <Suspense fallback={<TableSkeleton rows={4} />}>
        <List />
      </Suspense>
    </ConsolePage>
  );
}
