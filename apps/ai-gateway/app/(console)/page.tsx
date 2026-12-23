import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { Suspense } from "react";
import { LiveNow } from "@/components/live";
import { TotalFigures, TrafficCharts } from "@/components/metrics";
import { PageRefresh } from "@/components/page-refresh";
import { RangePicker } from "@/components/range-picker";
import { RankedList } from "@/components/ranked";
import { ChartsSkeleton, FiguresSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { type SearchRecord, toParams } from "@/lib/filters";
import { count, usd } from "@/lib/format";
import { loadGatewayState } from "@/lib/gateway";
import { parseRange, RANGE_MS, type RangeKey, rangeWindow } from "@/lib/range";
import {
  loadErrors,
  loadSeries,
  loadTopKeys,
  loadTopModels,
  loadTotals,
} from "@/lib/stats";

export const metadata: Metadata = { title: "Overview" };

async function Live() {
  return <LiveNow initial={await loadGatewayState()} />;
}

async function Traffic({ range, now }: { range: RangeKey; now: number }) {
  const window = rangeWindow(range, now);
  const [current, before, points, keys, models, errors] = await Promise.all([
    loadTotals({}, window.from, now),
    loadTotals({}, window.from - RANGE_MS[range], window.from),
    loadSeries({}, window),
    loadTopKeys({}, window.from, now),
    loadTopModels({}, window.from, now),
    loadErrors({}, window.from, now),
  ]);
  return (
    <>
      <TotalFigures now={current} before={before} />
      <TrafficCharts points={points} bucket={window.bucket} />
      <div className="grid gap-x-10 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
        <RankedList
          label="Keys"
          columns={["Tokens", "Cost"]}
          rows={keys.map((key) => ({
            key: key.id ?? key.label,
            label: key.label,
            href: key.id
              ? `/keys/${key.id}`
              : `/traces?range=${range}&key=${encodeURIComponent(key.label)}`,
            weight: key.tokens,
            value: count(key.tokens),
            second: usd(key.cost),
          }))}
        />
        <RankedList
          label="Models"
          columns={["Tokens", "Reqs"]}
          rows={models.map((model) => ({
            key: model.label,
            label: model.label,
            mono: true,
            href: `/traces?range=${range}&model=${encodeURIComponent(model.label)}`,
            weight: model.tokens,
            value: count(model.tokens),
            second: count(model.requests),
          }))}
        />
        <RankedList
          label="Errors"
          columns={["Reqs"]}
          rows={errors.map((error) => ({
            key: `${error.type}:${error.status}`,
            label: error.type,
            mono: true,
            href: `/traces?range=${range}&error=${encodeURIComponent(error.type)}`,
            detail: error.message,
            weight: error.requests,
            value: count(error.requests),
          }))}
        />
      </div>
    </>
  );
}

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const range = parseRange(toParams(await searchParams).get("range"));
  const now = Date.now();
  return (
    <ConsolePage className="gap-8">
      <PageRefresh every={30_000} />
      <ConsoleTitle title="Overview" actions={<RangePicker value={range} />} />
      <Suspense fallback={<div className="h-[7.5rem]" />}>
        <Live />
      </Suspense>
      <Suspense
        fallback={
          <>
            <FiguresSkeleton count={8} />
            <ChartsSkeleton />
          </>
        }
      >
        <Traffic range={range} now={now} />
      </Suspense>
    </ConsolePage>
  );
}
