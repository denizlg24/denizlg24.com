"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  Figures,
  LoadFailure,
  MetaDot,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Suspense } from "react";
import {
  Ago,
  CHECK_TONE,
  Dot,
  formatLatency,
  TONE_TEXT,
} from "@/components/marks";
import {
  areaLabel,
  CHECK_STATUS_LABELS,
  CHECK_STATUS_RANK,
  CHECK_STATUSES,
  type HealthRow,
  healthRowsFromChecks,
  healthRowsFromSnapshot,
  worstStatus,
} from "@/lib/health";
import { ALL, checksQuery, LIVE_MS, snapshotQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const SORT_KEYS = [
  "check",
  "area",
  "status",
  "latency",
  "failures",
  "lastOk",
] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "status", desc: false };

const KINDS = [
  { value: "service", label: "Services" },
  { value: "container", label: "Site containers" },
  { value: "edge", label: "Site edge" },
] as const;

function kindOf(row: HealthRow): string {
  return row.site ? row.site.probe : "service";
}

const ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_5.5rem_4.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,2fr)_8rem_6rem_5rem_4.5rem_5rem]";

function sortValue(row: HealthRow, key: SortKey): string | number | null {
  switch (key) {
    case "check":
      return row.site ? row.site.hostname : row.check;
    case "area":
      return `${areaLabel(row.area)}\u0000${row.check}`;
    case "status":
      return CHECK_STATUS_RANK[row.status] * 1_000_000 - (row.latencyMs ?? 0);
    case "latency":
      return row.latencyMs;
    case "failures":
      return row.consecutiveFailures;
    case "lastOk":
      return row.lastOkAt ? Date.parse(row.lastOkAt) : null;
  }
}

function HealthSkeleton() {
  return (
    <ConsolePage className="gap-6">
      <Skeleton className="h-8 w-40" />
      <div className="flex gap-12">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-12 w-20" />
        ))}
      </div>
      <Skeleton className="h-64 w-full" />
    </ConsolePage>
  );
}

function Health() {
  const url = useUrlState();
  const snapshot = useQuery(snapshotQuery, ALL, { intervalMs: LIVE_MS });
  const checks = useQuery(checksQuery, ALL, { intervalMs: LIVE_MS });
  const live = snapshot.data?.snapshot ?? null;
  const rows = live
    ? healthRowsFromSnapshot(live)
    : checks.data
      ? healthRowsFromChecks(checks.data)
      : null;

  if (!rows) {
    if (snapshot.loading || checks.loading) return <HealthSkeleton />;
    return (
      <ConsolePage>
        <LoadFailure
          error={snapshot.error ?? checks.error}
          onRetry={() => {
            void snapshot.reload();
            void checks.reload();
          }}
        />
      </ConsolePage>
    );
  }

  const query = url.get("q");
  const areas = url.getAll("area");
  const statuses = url.getAll("status");
  const kinds = url.getAll("kind");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const filtered = rows.filter(
    (row) =>
      (areas.length === 0 || areas.includes(row.area)) &&
      (statuses.length === 0 || statuses.includes(row.status)) &&
      (kinds.length === 0 || kinds.includes(kindOf(row))) &&
      matchesQuery(query, [
        row.check,
        row.area,
        areaLabel(row.area),
        row.message,
        row.site?.hostname,
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(
        toggleSort(sort, column, ["latency", "failures", "lastOk"]),
      ),
    });
  const count = (predicate: (row: HealthRow) => boolean) =>
    rows.filter(predicate).length;
  const overall = worstStatus(rows);
  const areaNames = [...new Set(rows.map((row) => row.area))].sort((a, b) =>
    areaLabel(a).localeCompare(areaLabel(b)),
  );

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Health"
        meta={
          live ? (
            <>
              <span>forge-health</span>
              <MetaDot />
              <span>
                sampled <Ago value={live.sampledAt} suffix />
              </span>
              {live.overruns > 0 ? (
                <>
                  <MetaDot />
                  <span className="text-status-warning">
                    {live.overruns} overruns
                  </span>
                </>
              ) : null}
            </>
          ) : (
            <>
              <span>control plane checks</span>
              <MetaDot />
              <span>
                {snapshot.data?.configured
                  ? "sentinel unreadable"
                  : "no sentinel configured"}
              </span>
            </>
          )
        }
      />

      <Figures
        figures={[
          {
            label: "Overall",
            value: CHECK_STATUS_LABELS[overall],
            tone:
              CHECK_TONE[overall] === "good"
                ? "good"
                : CHECK_TONE[overall] === "critical"
                  ? "critical"
                  : CHECK_TONE[overall] === "muted"
                    ? "muted"
                    : "warning",
          },
          {
            label: "Passing",
            value: `${count((row) => row.status === "ok")}/${rows.length}`,
          },
          ...(["down", "degraded", "slow"] as const).map((status) => {
            const total = count((row) => row.status === status);
            return {
              label: CHECK_STATUS_LABELS[status],
              value: String(total),
              tone:
                total === 0
                  ? ("muted" as const)
                  : status === "down"
                    ? ("critical" as const)
                    : ("warning" as const),
              href: total > 0 ? `/health?status=${status}` : undefined,
            };
          }),
          ...(live?.pressure?.memory
            ? [
                {
                  label: "Memory stall",
                  value: `${live.pressure.memory.some.toFixed(1)}%`,
                  tone: "muted" as const,
                  detail:
                    live.memory !== null
                      ? `${(live.memory.availableMb / 1024).toFixed(1)} GB available`
                      : undefined,
                },
              ]
            : []),
        ]}
      />

      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search checks, hosts, messages"
        shown={filtered.length}
        total={rows.length}
        facets={[
          {
            key: "status",
            label: "Status",
            options: CHECK_STATUSES.filter((status) =>
              rows.some((row) => row.status === status),
            ).map((status) => ({
              value: status,
              label: CHECK_STATUS_LABELS[status],
              icon: <Dot tone={CHECK_TONE[status]} />,
              hint: count((row) => row.status === status),
            })),
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
          {
            key: "area",
            label: "Area",
            options: areaNames.map((area) => ({
              value: area,
              label: areaLabel(area),
              hint: count((row) => row.area === area),
            })),
            selected: areas,
            onChange: (value) => url.set({ area: value }),
          },
          ...(rows.some((row) => row.site)
            ? [
                {
                  key: "kind",
                  label: "Probe",
                  options: KINDS.map((kind) => ({
                    value: kind.value,
                    label: kind.label,
                    hint: count((row) => kindOf(row) === kind.value),
                  })),
                  selected: kinds,
                  onChange: (value: string[]) => url.set({ kind: value }),
                },
              ]
            : []),
        ]}
      />

      {sorted.length === 0 ? (
        <EmptyLine label={rows.length === 0 ? "No checks" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="check" sort={sort} onSort={onSort}>
              Check
            </SortHeader>
            <SortHeader
              column="area"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Area
            </SortHeader>
            <SortHeader column="status" sort={sort} onSort={onSort}>
              Status
            </SortHeader>
            <SortHeader
              column="latency"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Latency
            </SortHeader>
            <SortHeader
              column="failures"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Fails
            </SortHeader>
            <SortHeader
              column="lastOk"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Last OK
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((row) => (
              <li key={row.id} className={TABLE_ROW}>
                <div className={cn(ROW, "py-1.5")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot
                      tone={CHECK_TONE[row.status]}
                      pulse={row.status === "down"}
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate text-[13px] font-medium text-accent-strong">
                          {row.site ? row.site.hostname : row.check}
                        </span>
                        {row.site ? (
                          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                            {row.site.probe}
                          </span>
                        ) : null}
                      </span>
                      {row.message ? (
                        <span
                          title={row.message}
                          className="truncate font-mono text-[11px] text-muted-foreground"
                        >
                          {row.message}
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span className="hidden truncate text-xs text-muted-foreground md:block">
                    {areaLabel(row.area)}
                  </span>
                  <span
                    className={cn(
                      "text-[13px]",
                      TONE_TEXT[CHECK_TONE[row.status]],
                    )}
                  >
                    {CHECK_STATUS_LABELS[row.status]}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                    {formatLatency(row.latencyMs)}
                  </span>
                  <span
                    className={cn(
                      "hidden text-right font-mono text-xs tabular-nums md:block",
                      row.consecutiveFailures
                        ? "text-status-critical"
                        : "text-muted-foreground",
                    )}
                  >
                    {row.consecutiveFailures ?? "—"}
                  </span>
                  <span className="hidden text-right text-xs text-muted-foreground md:block">
                    <Ago value={row.lastOkAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ConsolePage>
  );
}

export default function HealthPage() {
  return (
    <Suspense fallback={<HealthSkeleton />}>
      <Health />
    </Suspense>
  );
}
