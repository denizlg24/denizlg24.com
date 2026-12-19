import type { Metadata } from "next";
import { MetricsControls } from "@/components/admin/service-data";
import { ResponseChart } from "@/components/response-chart";
import { loadMetrics, loadServices, signedIn } from "@/lib/admin-data";
import { RANGES, type Range, routeId } from "@/lib/admin-rows";

export const metadata: Metadata = { title: "Metrics" };

type Query = Record<string, string | string[] | undefined>;
const one = (query: Query, key: string) => {
  const value = query[key];
  return typeof value === "string" ? value : "";
};

export default async function MetricsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Query>;
}) {
  if (!(await signedIn())) return null;
  const id = routeId((await params).id);
  const query = await searchParams;
  const region = one(query, "region").slice(0, 40) || "eu";
  const range: Range =
    RANGES.find((value) => value === one(query, "range")) ?? "day";
  const [services, metrics] = await Promise.all([
    loadServices(),
    loadMetrics(id, region, range),
  ]);
  return (
    <MetricsControls
      service={id}
      services={services}
      regions={metrics.regions}
      region={region}
      range={range}
      summary={metrics.summary}
    >
      <ResponseChart
        points={metrics.points}
        from={metrics.from}
        to={metrics.to}
        outages={metrics.outages}
      />
    </MetricsControls>
  );
}
