"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsoleSection,
  EmptyLine,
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
import type { ForgeDiskIo, ForgeFilesystem } from "@repo/schemas/cloud";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Suspense } from "react";
import { Dot, fillTone, formatRate, Meter } from "@/components/marks";
import { ALL, agentQuery, LIVE_MS, platformQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const FS_SORTS = ["mount", "used", "free", "size"] as const;
type FsSort = (typeof FS_SORTS)[number];
const FS_ROW =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_5.5rem] items-center gap-x-6 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_6rem_6rem_6rem]";

function Filesystems({
  filesystems,
}: {
  filesystems: readonly ForgeFilesystem[];
}) {
  const url = useUrlState();
  const query = url.get("q");
  const types = url.getAll("fstype");
  const fill = url.getAll("fill");
  const sort = parseSort<FsSort>(url.get("sort"), FS_SORTS, {
    key: "used",
    desc: true,
  });
  const band = (filesystem: ForgeFilesystem) =>
    fillTone(filesystem.usagePercent, 85, 95);
  const filtered = filesystems.filter(
    (filesystem) =>
      (types.length === 0 || types.includes(filesystem.fstype)) &&
      (fill.length === 0 || fill.includes(band(filesystem))) &&
      matchesQuery(query, [
        filesystem.mount,
        filesystem.device,
        filesystem.fstype,
      ]),
  );
  const sorted = sortRows(filtered, sort, (filesystem, key) => {
    switch (key) {
      case "mount":
        return filesystem.mount;
      case "used":
        return filesystem.usagePercent;
      case "free":
        return filesystem.freeBytes;
      case "size":
        return filesystem.totalBytes;
    }
  });
  const onSort = (column: FsSort) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["used", "free", "size"])),
    });

  return (
    <ConsoleSection label="Filesystems" count={filesystems.length}>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search mounts and devices"
        shown={filtered.length}
        total={filesystems.length}
        facets={[
          {
            key: "fill",
            label: "Fill",
            options: [
              {
                value: "critical",
                label: "95% and over",
                icon: <Dot tone="critical" />,
              },
              {
                value: "warning",
                label: "85–95%",
                icon: <Dot tone="warning" />,
              },
              { value: "good", label: "Under 85%", icon: <Dot tone="good" /> },
            ].map((option) => ({
              ...option,
              hint: filesystems.filter(
                (filesystem) => band(filesystem) === option.value,
              ).length,
            })),
            selected: fill,
            onChange: (value) => url.set({ fill: value }),
          },
          {
            key: "fstype",
            label: "Type",
            options: [
              ...new Set(filesystems.map((filesystem) => filesystem.fstype)),
            ]
              .sort()
              .map((type) => ({
                value: type,
                label: type,
                hint: filesystems.filter(
                  (filesystem) => filesystem.fstype === type,
                ).length,
              })),
            selected: types,
            onChange: (value) => url.set({ fstype: value }),
          },
        ]}
      />
      {sorted.length === 0 ? (
        <EmptyLine
          label={
            filesystems.length === 0 ? "No filesystems reported" : "No matches"
          }
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(FS_ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="mount" sort={sort} onSort={onSort}>
              Mount
            </SortHeader>
            <SortHeader
              column="used"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Used
            </SortHeader>
            <SortHeader column="free" sort={sort} onSort={onSort} align="end">
              Free
            </SortHeader>
            <SortHeader
              column="size"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Size
            </SortHeader>
            <span className="hidden text-right text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              Type
            </span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((filesystem) => (
              <li key={filesystem.mount} className={TABLE_ROW}>
                <div className={cn(FS_ROW, "py-1.5")}>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-mono text-[13px] font-medium text-accent-strong">
                      {filesystem.mount}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {filesystem.device}
                    </span>
                  </span>
                  <span className="hidden items-center gap-3 md:flex">
                    <Meter
                      percent={filesystem.usagePercent}
                      tone={band(filesystem)}
                      label={`${filesystem.mount} usage`}
                    />
                    <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-accent-strong">
                      {Math.round(filesystem.usagePercent)}%
                    </span>
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                    {formatBytes(filesystem.freeBytes)}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {formatBytes(filesystem.totalBytes)}
                  </span>
                  <span className="hidden text-right font-mono text-xs text-muted-foreground md:block">
                    {filesystem.fstype}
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

const IO_ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-center gap-x-6 md:grid-cols-[minmax(0,1fr)_6rem_6rem_5rem_minmax(0,1fr)]";

function BlockDevices({ disks }: { disks: readonly ForgeDiskIo[] }) {
  return (
    <ConsoleSection label="Block devices" count={disks.length || undefined}>
      {disks.length === 0 ? (
        <EmptyLine label="No block device counters" />
      ) : (
        <div className="flex flex-col">
          <div
            className={cn(
              IO_ROW,
              "h-8 min-h-0 border-b text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase",
            )}
          >
            <span>Device</span>
            <span className="text-right">Read</span>
            <span className="text-right">Write</span>
            <span className="hidden text-right md:block">IOPS</span>
            <span className="hidden md:block">Busy</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {[...disks]
              .sort((a, b) => b.utilizationPercent - a.utilizationPercent)
              .map((disk) => (
                <li key={disk.device} className={cn(IO_ROW, "py-1")}>
                  <span className="truncate font-mono text-[13px] text-accent-strong">
                    {disk.device}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                    {formatRate(disk.readBytesPerSecond)}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                    {formatRate(disk.writeBytesPerSecond)}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {Math.round(disk.readsPerSecond + disk.writesPerSecond)}
                  </span>
                  <span className="hidden items-center gap-3 md:flex">
                    <Meter
                      percent={disk.utilizationPercent}
                      tone={fillTone(disk.utilizationPercent, 70, 90)}
                      label={`${disk.device} busy`}
                    />
                    <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {Math.round(disk.utilizationPercent)}%
                    </span>
                  </span>
                </li>
              ))}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

function Tiers() {
  const platform = useQuery(platformQuery, ALL, { intervalMs: LIVE_MS });
  const disks = platform.data?.disks ?? [];
  if (disks.length === 0) return null;
  return (
    <ConsoleSection label="Storage tiers" count={disks.length}>
      <ul className="grid gap-x-10 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {disks.map((disk) => (
          <li key={disk.uuid ?? disk.device} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2">
                <Dot tone={disk.online ? "good" : "critical"} />
                <span className="text-[13px] font-medium text-accent-strong uppercase">
                  {disk.kind ?? "disk"}
                </span>
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {disk.device}
                </span>
              </span>
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {formatBytes(disk.availableBytes)} free
              </span>
            </div>
            <Meter
              percent={disk.usagePercent}
              tone={fillTone(disk.usagePercent, 85, 95)}
              label={`${disk.kind ?? disk.device} usage`}
            />
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {formatBytes(disk.usedBytes)} of {formatBytes(disk.totalBytes)}
              {disk.utilizationPercent !== undefined
                ? ` · ${Math.round(disk.utilizationPercent)}% busy`
                : ""}
            </span>
          </li>
        ))}
      </ul>
    </ConsoleSection>
  );
}

function Disks() {
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const host = agent.data?.agent?.host;
  if (!host) {
    if (agent.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure
        error={agent.error ?? agent.data?.errors.agent?.split("\n")[0] ?? null}
        onRetry={() => void agent.reload()}
      />
    );
  }
  return (
    <div className="flex flex-col gap-10">
      <Filesystems filesystems={host.filesystems} />
      <Tiers />
      <BlockDevices disks={host.disks} />
    </div>
  );
}

export default function DisksPage() {
  return (
    <Suspense>
      <Disks />
    </Suspense>
  );
}
