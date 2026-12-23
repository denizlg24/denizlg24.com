import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PromptsView } from "@/components/prompts-view";
import { TableSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { loadPrompts, loadPromptUse } from "@/lib/prompts";

export const metadata: Metadata = { title: "Prompts" };

async function List() {
  const [prompts, use] = await Promise.all([loadPrompts(), loadPromptUse()]);
  return (
    <PromptsView
      prompts={prompts.map((prompt) => {
        const own = use.filter((entry) => entry.promptId === prompt.id);
        const live =
          own.find((entry) => entry.version === prompt.productionVersion) ??
          own[0];
        return {
          ...prompt,
          requests: own.reduce((total, entry) => total + entry.requests, 0),
          durationP50: live?.durationP50 ?? null,
          score: live?.score ?? null,
        };
      })}
    />
  );
}

export default async function PromptsPage() {
  if (!(await signedIn())) return null;
  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Prompts"
        actions={
          <Button asChild size="sm">
            <Link href="/prompts/new">
              <Plus />
              New prompt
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
