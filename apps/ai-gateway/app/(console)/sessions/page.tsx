import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import { parseSort } from "@repo/console/sort";
import type { Metadata } from "next";
import { Suspense } from "react";
import { RangePicker } from "@/components/range-picker";
import { SessionsView } from "@/components/sessions-view";
import { TableSkeleton } from "@/components/skeletons";
import { signedIn } from "@/lib/auth";
import { type SearchRecord, toParams } from "@/lib/filters";
import { loadKeys } from "@/lib/keys";
import { loadModels } from "@/lib/models";
import { parseRange } from "@/lib/range";
import { DEFAULT_SESSION_SORT, SESSION_SORTS } from "@/lib/session-query";
import { loadSessions } from "@/lib/sessions";

export const metadata: Metadata = { title: "Sessions" };

async function List({ params }: { params: URLSearchParams }) {
  const [{ rows, total }, keys, models] = await Promise.all([
    loadSessions(
      {
        range: parseRange(params.get("range"), "7d"),
        q: (params.get("q") ?? "").trim().slice(0, 200),
        keys: params.getAll("key"),
        models: params.getAll("model"),
        sort: parseSort(
          params.get("sort") ?? "",
          SESSION_SORTS,
          DEFAULT_SESSION_SORT,
        ),
        page: Math.min(
          10_000,
          Math.max(0, Math.trunc(Number(params.get("page")) || 0)),
        ),
      },
      Date.now(),
    ),
    loadKeys(),
    loadModels(),
  ]);
  return (
    <SessionsView
      sessions={rows}
      total={total}
      keys={keys.map((key) => ({ value: key.id, label: key.name }))}
      models={models.map((model) => model.id)}
    />
  );
}

export default async function SessionsPage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const params = toParams(await searchParams);
  return (
    <ConsolePage className="gap-5">
      <ConsoleTitle
        title="Sessions"
        actions={
          <RangePicker
            value={parseRange(params.get("range"), "7d")}
            resets={["page"]}
          />
        }
      />
      <Suspense fallback={<TableSkeleton rows={16} />}>
        <List params={params} />
      </Suspense>
    </ConsolePage>
  );
}
