"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, LoadFailure, TABLE_ROW } from "@repo/console/page";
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
import type { ObservabilityTarget } from "@repo/schemas/cloud";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ChartLine } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Ago, Dot, formatLatency, type Tone } from "@/components/marks";
import { isNotConfigured, NotConfigured } from "@/components/observability";
import { ALL, targetsQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const SORT_KEYS = ["target", "health", "scraped", "took"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "health", desc: false };

type Health = ObservabilityTarget["health"];
const HEALTH_TONE: Record<Health, Tone> = {
  up: "good",
  down: "critical",
  unknown: "muted",
};
const HEALTH_LABEL: Record<Health, string> = {
  up: "Up",
  down: "Down",
  unknown: "Unknown",
};
const HEALTH_RANK: Record<Health, number> = { down: 0, unknown: 1, up: 2 };

const ROW =
  "grid min-h-10 grid-cols-[minmax(0,1fr)_4rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_4rem_5rem_4.5rem_1.75rem]";

function TargetsList() {
  const url = useUrlState();
  const targets = useQuery(targetsQuery, ALL, { intervalMs: 15_000 });

  if (!targets.data) {
    if (isNotConfigured(targets)) {
      return <NotConfigured service="Prometheus" message={targets.error} />;
    }
    if (targets.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure
        error={targets.error}
        onRetry={() => void targets.reload()}
      />
    );
  }

  const rows = targets.data.targets;
  const query = url.get("q");
  const jobs = url.getAll("job");
  const health = url.getAll("health");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const filtered = rows.filter(
    (target) =>
      (jobs.length === 0 || jobs.includes(target.job)) &&
      (health.length === 0 || health.includes(target.health)) &&
      matchesQuery(query, [
        target.job,
        target.instance,
        target.scrapeUrl,
        target.lastError,
      ]),
  );
  const sorted = sortRows(filtered, sort, (target, key) => {
    switch (key) {
      case "target":
        return `${target.job}\u0000${target.instance}`;
      case "health":
        return `${HEALTH_RANK[target.health]}\u0000${target.job}\u0000${target.instance}`;
      case "scraped":
        return target.lastScrape ? Date.parse(target.lastScrape) : null;
      case "took":
        return target.scrapeDuration;
    }
  });
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["scraped", "took"])),
    });
  const jobNames = [...new Set(rows.map((target) => target.job))].sort();

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search jobs, instances, errors"
        shown={filtered.length}
        total={rows.length}
        facets={[
          {
            key: "health",
            label: "Health",
            options: (["up", "down", "unknown"] as const)
              .filter((value) => rows.some((target) => target.health === value))
              .map((value) => ({
                value,
                label: HEALTH_LABEL[value],
                icon: <Dot tone={HEALTH_TONE[value]} />,
                hint: rows.filter((target) => target.health === value).length,
              })),
            selected: health,
            onChange: (value) => url.set({ health: value }),
          },
          {
            key: "job",
            label: "Job",
            options: jobNames.map((job) => ({
              value: job,
              label: job,
              hint: rows.filter((target) => target.job === job).length,
            })),
            selected: jobs,
            onChange: (value) => url.set({ job: value }),
          },
        ]}
      />

      {sorted.length === 0 ? (
        <EmptyLine label={rows.length === 0 ? "No targets" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="target" sort={sort} onSort={onSort}>
              Target
            </SortHeader>
            <SortHeader column="health" sort={sort} onSort={onSort}>
              Health
            </SortHeader>
            <SortHeader
              column="scraped"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Scraped
            </SortHeader>
            <SortHeader
              column="took"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Took
            </SortHeader>
            <span className="hidden md:block" />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((target) => (
              <li
                key={`${target.job}:${target.instance}:${target.scrapeUrl}`}
                className={TABLE_ROW}
              >
                <div className={cn(ROW, "py-1.5")}>
                  <span className="flex min-w-0 items-start gap-2.5">
                    <Dot
                      tone={HEALTH_TONE[target.health]}
                      pulse={target.health === "down"}
                      className="mt-1.5"
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="shrink-0 text-[13px] font-medium text-accent-strong">
                          {target.job}
                        </span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {target.instance}
                        </span>
                      </span>
                      <span
                        title={target.scrapeUrl}
                        className="truncate font-mono text-[11px] text-muted-foreground"
                      >
                        {target.scrapeUrl}
                      </span>
                      {target.lastError ? (
                        <span className="font-mono text-[11px] break-words text-status-critical">
                          {target.lastError}
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "text-[13px]",
                      target.health === "up"
                        ? "text-muted-foreground"
                        : target.health === "down"
                          ? "text-status-critical"
                          : "text-muted-foreground",
                    )}
                  >
                    {HEALTH_LABEL[target.health]}
                  </span>
                  <span className="hidden text-right text-xs text-muted-foreground md:block">
                    <Ago value={target.lastScrape} />
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                    {formatLatency(target.scrapeDuration * 1_000)}
                  </span>
                  <Link
                    href={`/observability?query=${encodeURIComponent(`up{job="${target.job}", instance="${target.instance}"}`)}`}
                    aria-label={`Graph up for ${target.job}`}
                    title="up in Metrics"
                    className="hidden size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong md:flex"
                  >
                    <ChartLine className="size-3.5" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function TargetsPage() {
  return (
    <Suspense>
      <TargetsList />
    </Suspense>
  );
}
