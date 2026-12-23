import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { CompareView } from "@/components/compare-view";
import { PageRefresh } from "@/components/page-refresh";
import { signedIn } from "@/lib/auth";
import { parseCompareQuery } from "@/lib/eval-query";
import { loadComparison, loadRuns, loadRunsById } from "@/lib/evals";
import { type SearchRecord, toParams } from "@/lib/filters";
import { isLive } from "@/lib/labels";

export const metadata: Metadata = { title: "Compare evals" };

export default async function ComparePage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const url = toParams(await searchParams);
  const [recent, chosen] = await Promise.all([
    loadRuns(),
    loadRunsById(url.getAll("run").slice(0, 8)),
  ]);
  const runs = chosen.slice(0, 4);
  const older = runs.filter((run) => !recent.some(({ id }) => id === run.id));
  const comparison = await loadComparison(
    runs.map((run) => run.id),
    parseCompareQuery(url),
  );
  return (
    <ConsolePage width="wide" className="gap-8">
      <PageRefresh
        every={4_000}
        enabled={runs.some((run) => isLive(run.status))}
      />
      <ConsoleTitle
        crumbs={[{ href: "/evals", label: "Evals" }]}
        title="Compare"
      />
      <CompareView runs={runs} all={[...recent, ...older]} {...comparison} />
    </ConsolePage>
  );
}
