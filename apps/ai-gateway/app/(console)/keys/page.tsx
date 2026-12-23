import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { KeysView } from "@/components/keys-view";
import { PageRefresh } from "@/components/page-refresh";
import { TableSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { loadKeys, loadKeyTrends } from "@/lib/keys";
import { loadModels } from "@/lib/models";

export const metadata: Metadata = { title: "Keys" };

async function List() {
  const [keys, models, trends] = await Promise.all([
    loadKeys(),
    loadModels(),
    loadKeyTrends(Date.now()),
  ]);
  return (
    <KeysView
      keys={keys}
      models={models.map((model) => model.id)}
      trends={Object.fromEntries(trends)}
    />
  );
}

export default async function KeysPage() {
  if (!(await signedIn())) return null;
  return (
    <ConsolePage className="gap-6">
      <PageRefresh every={10_000} />
      <ConsoleTitle
        title="Keys"
        actions={
          <Button asChild size="sm">
            <Link href="/keys/new">
              <Plus />
              New key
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
