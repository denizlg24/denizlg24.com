"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  MetaDot,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Database, SquareTerminal } from "lucide-react";
import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { Suspense } from "react";
import { formatCount, Meter } from "@/components/marks";
import { type EngineInfo, engineById } from "@/lib/engines";
import { mongoCollectionsQuery, pgTablesQuery, SLOW_MS } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { queryHref } from "@/lib/sql";

const SORTS = ["name", "rows", "size", "indexes"] as const;
type Sort = (typeof SORTS)[number];
const ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_5rem_5.5rem] items-center gap-x-6 md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_6rem_6rem_5rem]";

interface ItemRow {
  name: string;
  rows: number;
  sizeBytes: number;
  indexes: number | null;
  detail: string | null;
}

function Items({
  engine,
  database,
  items,
}: {
  engine: EngineInfo;
  database: string;
  items: ItemRow[];
}) {
  const url = useUrlState();
  const query = url.get("q");
  const sort = parseSort<Sort>(url.get("sort"), SORTS, {
    key: "size",
    desc: true,
  });
  const filtered = items.filter((item) =>
    matchesQuery(query, [item.name, item.detail]),
  );
  const sorted = sortRows(filtered, sort, (item, key) => {
    switch (key) {
      case "name":
        return item.name;
      case "rows":
        return item.rows;
      case "size":
        return item.sizeBytes;
      case "indexes":
        return item.indexes;
    }
  });
  const largest = Math.max(1, ...items.map((item) => item.sizeBytes));
  const noun = engine.id === "postgres" ? "tables" : "collections";
  const onSort = (column: Sort) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["rows", "size", "indexes"])),
    });

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder={`Search ${noun}`}
        shown={filtered.length}
        total={items.length}
      />
      {sorted.length === 0 ? (
        <EmptyLine label={items.length === 0 ? `No ${noun}` : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              {engine.id === "postgres" ? "Table" : "Collection"}
            </SortHeader>
            <span className="hidden md:block" />
            <SortHeader column="rows" sort={sort} onSort={onSort} align="end">
              {engine.id === "postgres" ? "Rows" : "Docs"}
            </SortHeader>
            <SortHeader column="size" sort={sort} onSort={onSort} align="end">
              Size
            </SortHeader>
            <SortHeader
              column="indexes"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Indexes
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((item) => (
              <li key={item.name} className={TABLE_ROW}>
                <div className={cn(ROW, "py-1.5")}>
                  <span className="flex min-w-0 items-baseline gap-2">
                    <Link
                      href={`/engines/${engine.id}/databases/${encodeURIComponent(database)}/${encodeURIComponent(item.name)}`}
                      className={cn(ROW_LINK, "font-mono")}
                    >
                      {item.name}
                    </Link>
                    {item.detail ? (
                      <span className="truncate text-[11px] text-muted-foreground">
                        {item.detail}
                      </span>
                    ) : null}
                  </span>
                  <span className="hidden md:block">
                    <Meter
                      percent={(item.sizeBytes / largest) * 100}
                      tone="good"
                      label={`${item.name} size`}
                    />
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                    {engine.id === "postgres" ? "~" : ""}
                    {formatCount(item.rows)}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                    {formatBytes(item.sizeBytes)}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {item.indexes ?? "—"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function DatabaseDetail() {
  const params = useParams<{ engine: string; database: string }>();
  const engine = engineById(params.engine);
  const database = decodeURIComponent(params.database);
  const tables = useQuery(
    pgTablesQuery,
    engine?.id === "postgres" ? database : null,
    { intervalMs: SLOW_MS },
  );
  const collections = useQuery(
    mongoCollectionsQuery,
    engine?.id === "mongodb" ? database : null,
    { intervalMs: SLOW_MS },
  );
  if (!engine?.browsable) notFound();
  const source = engine.id === "postgres" ? tables : collections;
  const items: ItemRow[] | null =
    engine.id === "postgres"
      ? (tables.data?.map((table) => ({
          name: table.name,
          rows: table.rowEstimate,
          sizeBytes: table.sizeBytes,
          indexes: null,
          detail: table.schema === "public" ? null : table.schema,
        })) ?? null)
      : (collections.data?.map((collection) => ({
          name: collection.name,
          rows: collection.documentCount,
          sizeBytes: collection.sizeBytes,
          indexes: collection.indexCount,
          detail: collection.type === "collection" ? null : collection.type,
        })) ?? null);
  const total = items?.reduce((sum, item) => sum + item.sizeBytes, 0) ?? 0;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        crumbs={[
          { href: "/engines", label: "Engines" },
          { href: `/engines/${engine.id}`, label: engine.label },
          { href: `/engines/${engine.id}/databases`, label: "Databases" },
        ]}
        title={<span className="font-mono text-2xl">{database}</span>}
        mark={<Database className="size-5" />}
        meta={
          items ? (
            <>
              <span>
                {items.length}{" "}
                {engine.id === "postgres" ? "tables" : "collections"}
              </span>
              <MetaDot />
              <span>{formatBytes(total)}</span>
            </>
          ) : null
        }
        actions={
          engine.id === "postgres" ? (
            <Button asChild size="sm" variant="outline">
              <Link href={queryHref(database, items ?? [])}>
                <SquareTerminal />
                Query
              </Link>
            </Button>
          ) : null
        }
      />
      {items ? (
        <Items engine={engine} database={database} items={items} />
      ) : source.loading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <LoadFailure
          error={source.error}
          onRetry={() => void source.reload()}
        />
      )}
    </ConsolePage>
  );
}

export default function DatabasePage() {
  return (
    <Suspense>
      <DatabaseDetail />
    </Suspense>
  );
}
