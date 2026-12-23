import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { Skeleton } from "@repo/ui/skeleton";
import type { Metadata } from "next";
import { Suspense } from "react";
import { RangePicker } from "@/components/range-picker";
import { TableSkeleton } from "@/components/skeletons";
import { TraceHistogram } from "@/components/trace-histogram";
import { TracesView } from "@/components/traces-view";
import { signedIn } from "@/lib/auth";
import { loadDatasets } from "@/lib/datasets";
import { parseTraceFilter, type SearchRecord, toParams } from "@/lib/filters";
import { exact } from "@/lib/format";
import { loadPrompts } from "@/lib/prompts";
import {
  loadTraceFacets,
  loadTraceHistogram,
  loadTracePage,
} from "@/lib/traces";

export const metadata: Metadata = { title: "Traces" };

type Histogram = ReturnType<typeof loadTraceHistogram>;

async function Bars({ data, brushed }: { data: Histogram; brushed: boolean }) {
  const { points, bucket } = await data;
  return <TraceHistogram points={points} bucket={bucket} brushed={brushed} />;
}

async function Total({ data }: { data: Histogram }) {
  return <span>{exact((await data).total)} in range</span>;
}

async function List({
  params,
  now,
  histogram,
}: {
  params: URLSearchParams;
  now: number;
  histogram: React.ReactNode;
}) {
  const [page, facets, datasets, prompts] = await Promise.all([
    loadTracePage(params, now),
    loadTraceFacets(),
    loadDatasets(),
    loadPrompts(),
  ]);
  return (
    <TracesView
      page={page}
      facets={facets}
      datasets={datasets.map(({ id, name, items }) => ({ id, name, items }))}
      prompts={prompts.map(({ id, name }) => ({ id, name }))}
      histogram={histogram}
    />
  );
}

export default async function TracesPage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const params = toParams(await searchParams);
  const filter = parseTraceFilter(params);
  const now = Date.now();
  const histogram = loadTraceHistogram(params, now);
  const brushed = filter.from !== null && filter.to !== null;
  return (
    <ConsolePage width="wide" className="gap-5">
      <ConsoleTitle
        title="Traces"
        meta={
          <Suspense fallback={<Skeleton className="h-3 w-24" />}>
            <Total data={histogram} />
          </Suspense>
        }
        actions={
          <RangePicker
            value={filter.range}
            inactive={brushed}
            resets={["from", "to", "after", "before"]}
          />
        }
      />
      <Suspense fallback={<TableSkeleton rows={16} />}>
        <List
          params={params}
          now={now}
          histogram={
            <Suspense
              key="histogram"
              fallback={<Skeleton className="mt-5 h-12 w-full" />}
            >
              <Bars data={histogram} brushed={brushed} />
            </Suspense>
          }
        />
      </Suspense>
    </ConsolePage>
  );
}
