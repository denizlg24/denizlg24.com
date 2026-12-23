import type { Metadata } from "next";
import { Suspense } from "react";
import { RangePicker } from "@/components/range-picker";
import { ScopeMetrics } from "@/components/scope-metrics";
import { MetricsSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { type SearchRecord, toParams } from "@/lib/filters";
import { parseRange } from "@/lib/range";
import { isUuid } from "@/lib/traces";

export const metadata: Metadata = { title: "Key usage" };

export default async function KeyUsagePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  if (!isUuid(id)) return null;
  const range = parseRange(toParams(await searchParams).get("range"), "7d");
  return (
    <>
      <div className="-my-4 flex justify-end">
        <RangePicker value={range} />
      </div>
      <Suspense fallback={<MetricsSkeleton />}>
        <ScopeMetrics
          scope={{ keyId: id }}
          range={range}
          now={Date.now()}
          drill={{ key: id }}
        />
      </Suspense>
    </>
  );
}
