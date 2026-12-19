"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  EmptyLine,
  LoadFailure,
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
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Lock } from "lucide-react";
import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { Suspense } from "react";
import { Meter } from "@/components/marks";
import { engineById } from "@/lib/engines";
import {
  ALL,
  mongoDatabasesQuery,
  pgDatabasesQuery,
  SLOW_MS,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

const SORTS = ["name", "size"] as const;
type Sort = (typeof SORTS)[number];
const ROW =
  "grid min-h-10 grid-cols-[minmax(0,1fr)_5.5rem] items-center gap-x-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem_6rem]";

interface DatabaseRow {
  name: string;
  sizeBytes: number;
  system: boolean;
  empty: boolean;
}

function Databases() {
  const params = useParams<{ engine: string }>();
  const engine = engineById(params.engine);
  const url = useUrlState();
  const pg = useQuery(
    pgDatabasesQuery,
    engine?.id === "postgres" ? ALL : null,
    {
      intervalMs: SLOW_MS,
    },
  );
  const mongo = useQuery(
    mongoDatabasesQuery,
    engine?.id === "mongodb" ? ALL : null,
    { intervalMs: SLOW_MS },
  );
  if (!engine?.browsable) notFound();
  const source = engine.id === "postgres" ? pg : mongo;
  const rows: DatabaseRow[] | null =
    engine.id === "postgres"
      ? (pg.data?.map((database) => ({
          name: database.name,
          sizeBytes: database.sizeBytes,
          system: database.isProtected,
          empty: false,
        })) ?? null)
      : (mongo.data?.map((database) => ({
          name: database.name,
          sizeBytes: database.sizeBytes,
          system: database.isProtected,
          empty: database.empty,
        })) ?? null);

  if (!rows) {
    if (source.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure error={source.error} onRetry={() => void source.reload()} />
    );
  }

  const query = url.get("q");
  const kinds = url.getAll("kind");
  const sort = parseSort<Sort>(url.get("sort"), SORTS, {
    key: "size",
    desc: true,
  });
  const filtered = rows.filter(
    (row) =>
      (kinds.length === 0 || kinds.includes(row.system ? "system" : "app")) &&
      matchesQuery(query, [row.name]),
  );
  const sorted = sortRows(filtered, sort, (row, key) =>
    key === "name" ? row.name : row.sizeBytes,
  );
  const largest = Math.max(1, ...rows.map((row) => row.sizeBytes));
  const total = rows.reduce((sum, row) => sum + row.sizeBytes, 0);
  const onSort = (column: Sort) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["size"])) });

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search databases"
        shown={filtered.length}
        total={rows.length}
        facets={[
          {
            key: "kind",
            label: "Kind",
            options: [
              {
                value: "app",
                label: "App databases",
                hint: rows.filter((row) => !row.system).length,
              },
              {
                value: "system",
                label: "System",
                icon: <Lock />,
                hint: rows.filter((row) => row.system).length,
              },
            ],
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
        ]}
      >
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {formatBytes(total)}
        </span>
      </FilterBar>
      {sorted.length === 0 ? (
        <EmptyLine label={rows.length === 0 ? "No databases" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Database
            </SortHeader>
            <span className="hidden md:block" />
            <SortHeader column="size" sort={sort} onSort={onSort} align="end">
              Size
            </SortHeader>
            <span className="hidden text-right text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              Share
            </span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((row) => (
              <li key={row.name} className={TABLE_ROW}>
                <div className={cn(ROW, "py-1.5")}>
                  <span className="flex min-w-0 items-center gap-2">
                    <Link
                      href={`/engines/${engine.id}/databases/${encodeURIComponent(row.name)}`}
                      className={cn(ROW_LINK, "font-mono")}
                    >
                      {row.name}
                    </Link>
                    {row.system ? (
                      <Lock
                        aria-label="System database"
                        className="size-3 shrink-0 text-muted-foreground"
                      />
                    ) : null}
                    {row.empty ? (
                      <span className="text-[11px] text-muted-foreground">
                        empty
                      </span>
                    ) : null}
                  </span>
                  <span className="hidden md:block">
                    <Meter
                      percent={(row.sizeBytes / largest) * 100}
                      tone="good"
                      label={`${row.name} size`}
                    />
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                    {formatBytes(row.sizeBytes)}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {total > 0
                      ? `${((row.sizeBytes / total) * 100).toFixed(1)}%`
                      : "—"}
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

export default function DatabasesPage() {
  return (
    <Suspense>
      <Databases />
    </Suspense>
  );
}
