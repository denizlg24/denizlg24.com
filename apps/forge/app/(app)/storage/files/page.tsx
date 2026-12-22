"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsoleSection,
  EmptyLine,
  Figures,
  LoadFailure,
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
import { Suspense } from "react";
import { formatCount, Meter } from "@/components/marks";
import {
  ALL,
  largestFilesQuery,
  SLOW_MS,
  storageStatsQuery,
  storageTypesQuery,
  storageUsersQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

function Breakdown({
  label,
  rows,
}: {
  label: string;
  rows: readonly { key: string; files: number; bytes: number }[];
}) {
  const top = Math.max(1, ...rows.map((row) => row.bytes));
  return (
    <ConsoleSection label={label} count={rows.length || undefined}>
      {rows.length === 0 ? (
        <EmptyLine label="Nothing stored" />
      ) : (
        <ul className="flex flex-col gap-2.5">
          {rows.slice(0, 10).map((row) => (
            <li key={row.key} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate font-mono text-[13px] text-accent-strong">
                  {row.key}
                </span>
                <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                  {formatCount(row.files)} · {formatBytes(row.bytes)}
                </span>
              </div>
              <Meter
                percent={(row.bytes / top) * 100}
                tone="good"
                label={`${row.key} share`}
              />
            </li>
          ))}
        </ul>
      )}
    </ConsoleSection>
  );
}

const FILE_SORTS = ["name", "size", "owner"] as const;
type FileSort = (typeof FILE_SORTS)[number];
const FILE_ROW =
  "grid min-h-10 grid-cols-[minmax(0,1fr)_5.5rem] items-center gap-x-6 md:grid-cols-[minmax(0,1fr)_6rem_3.5rem_6rem]";

function LargestFiles() {
  const url = useUrlState();
  const files = useQuery(largestFilesQuery, ALL, { intervalMs: SLOW_MS });
  const list = files.data ?? [];
  const query = url.get("q");
  const tiers = url.getAll("tier");
  const owners = url.getAll("owner");
  const sort = parseSort<FileSort>(url.get("sort"), FILE_SORTS, {
    key: "size",
    desc: true,
  });
  const filtered = list.filter(
    (file) =>
      (tiers.length === 0 || tiers.includes(file.tier)) &&
      (owners.length === 0 || owners.includes(file.ownerUsername)) &&
      matchesQuery(query, [file.filename, file.path, file.ownerUsername]),
  );
  const sorted = sortRows(filtered, sort, (file, key) =>
    key === "name"
      ? file.filename
      : key === "owner"
        ? file.ownerUsername
        : file.sizeBytes,
  );
  const onSort = (column: FileSort) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["size"])) });

  return (
    <ConsoleSection label="Largest files" count={list.length || undefined}>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search names and paths"
        shown={filtered.length}
        total={list.length}
        facets={[
          {
            key: "tier",
            label: "Tier",
            options: [...new Set(list.map((file) => file.tier))].map(
              (tier) => ({
                value: tier,
                label: tier.toUpperCase(),
                hint: list.filter((file) => file.tier === tier).length,
              }),
            ),
            selected: tiers,
            onChange: (value) => url.set({ tier: value }),
          },
          {
            key: "owner",
            label: "Owner",
            options: [...new Set(list.map((file) => file.ownerUsername))]
              .sort()
              .map((owner) => ({
                value: owner,
                label: owner,
                hint: list.filter((file) => file.ownerUsername === owner)
                  .length,
              })),
            selected: owners,
            onChange: (value) => url.set({ owner: value }),
          },
        ]}
      />
      {sorted.length === 0 ? (
        files.loading ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <EmptyLine label={list.length === 0 ? "No files" : "No matches"} />
        )
      ) : (
        <div className="flex flex-col">
          <div className={cn(FILE_ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              File
            </SortHeader>
            <SortHeader
              column="owner"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Owner
            </SortHeader>
            <span className="hidden text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              Tier
            </span>
            <SortHeader column="size" sort={sort} onSort={onSort} align="end">
              Size
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((file) => (
              <li key={file.id} className={TABLE_ROW}>
                <div className={cn(FILE_ROW, "py-1.5")}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[13px] font-medium text-accent-strong">
                      {file.filename}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {file.path}
                    </span>
                  </span>
                  <span className="hidden truncate text-xs text-muted-foreground md:block">
                    {file.ownerUsername}
                  </span>
                  <span className="hidden font-mono text-[11px] text-muted-foreground uppercase md:block">
                    {file.tier}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                    {formatBytes(file.sizeBytes)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

function Files() {
  const stats = useQuery(storageStatsQuery, ALL, { intervalMs: SLOW_MS });
  const types = useQuery(storageTypesQuery, ALL, { intervalMs: SLOW_MS });
  const users = useQuery(storageUsersQuery, ALL, { intervalMs: SLOW_MS });
  if (!stats.data) {
    if (stats.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure error={stats.error} onRetry={() => void stats.reload()} />
    );
  }
  const { files, tiers, folders, users: userCount } = stats.data;
  const hot = tiers.ssd.totalSizeBytes;
  const cold = tiers.hdd.totalSizeBytes;
  const hotShare = hot + cold > 0 ? (hot / (hot + cold)) * 100 : 0;

  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col gap-4">
        <Figures
          figures={[
            {
              label: "Files",
              value: formatCount(files.count),
              detail: formatBytes(files.totalSizeBytes),
            },
            {
              label: "Folders",
              value: formatCount(folders.count),
              tone: "muted",
            },
            {
              label: "Accounts",
              value: String(userCount.count),
              tone: "muted",
            },
            {
              label: "Hot tier",
              value: formatBytes(hot),
              detail: `${formatCount(tiers.ssd.fileCount)} files on SSD`,
            },
            {
              label: "Cold tier",
              value: formatBytes(cold),
              detail: `${formatCount(tiers.hdd.fileCount)} files on HDD`,
            },
          ]}
        />
        <div className="flex max-w-xl items-center gap-3">
          <Meter
            percent={hotShare}
            tone="good"
            label="Share of bytes on the hot tier"
          />
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
            {hotShare.toFixed(0)}% hot
          </span>
        </div>
      </div>
      <div className="grid gap-10 lg:grid-cols-2">
        <Breakdown
          label="By type"
          rows={(types.data ?? []).map((row) => ({
            key: row.extension === "—" ? "no extension" : `.${row.extension}`,
            files: row.fileCount,
            bytes: row.totalSizeBytes,
          }))}
        />
        <Breakdown
          label="By account"
          rows={[...(users.data ?? [])]
            .sort((a, b) => b.totalSizeBytes - a.totalSizeBytes)
            .map((row) => ({
              key: row.username,
              files: row.fileCount,
              bytes: row.totalSizeBytes,
            }))}
        />
      </div>
      <LargestFiles />
    </div>
  );
}

export default function FilesPage() {
  return (
    <Suspense>
      <Files />
    </Suspense>
  );
}
