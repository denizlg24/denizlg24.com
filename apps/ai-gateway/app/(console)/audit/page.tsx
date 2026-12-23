import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { Suspense } from "react";
import { AuditView } from "@/components/audit-view";
import { TableSkeleton } from "@/components/skeletons";
import { loadAudit, loadAuditFacets } from "@/lib/audit";
import { signedIn } from "@/lib/auth";
import { type SearchRecord, toParams } from "@/lib/filters";

export const metadata: Metadata = { title: "Audit" };

async function List({ params }: { params: URLSearchParams }) {
  const before = Number(params.get("before"));
  const [{ rows, next }, facets] = await Promise.all([
    loadAudit({
      q: (params.get("q") ?? "").trim().slice(0, 200),
      actions: params.getAll("action"),
      types: params.getAll("type"),
      before: Number.isSafeInteger(before) && before > 0 ? before : null,
    }),
    loadAuditFacets(),
  ]);
  return <AuditView events={rows} next={next} facets={facets} />;
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const params = toParams(await searchParams);
  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle title="Audit" />
      <Suspense fallback={<TableSkeleton rows={16} />}>
        <List params={params} />
      </Suspense>
    </ConsolePage>
  );
}
