"use client";

import { formatBytes, formatDurationSeconds } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsoleSection,
  EmptyLine,
  type Figure,
  Figures,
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
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { Suspense } from "react";
import {
  Ago,
  CHECK_TONE,
  Dot,
  formatCount,
  formatLatency,
  Meter,
  TONE_TEXT,
} from "@/components/marks";
import { type EngineInfo, engineById, engineHealthRows } from "@/lib/engines";
import { CHECK_STATUS_LABELS } from "@/lib/health";
import {
  ALL,
  bucketsQuery,
  LIVE_MS,
  mongoDatabasesQuery,
  pgDatabasesQuery,
  platformQuery,
  SLOW_MS,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { useHealthRows } from "@/lib/use-health-rows";

function Checks({ engine }: { engine: EngineInfo }) {
  const { rows } = useHealthRows();
  const checks = engineHealthRows(engine, rows);
  return (
    <ConsoleSection label="Checks" count={checks.length || undefined}>
      {checks.length === 0 ? (
        <EmptyLine label="No checks report on this engine" />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {checks.map((check) => (
            <li
              key={check.id}
              className="flex min-h-10 items-center gap-3 py-1.5"
            >
              <Dot
                tone={CHECK_TONE[check.status]}
                pulse={check.status === "down"}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] font-medium text-accent-strong">
                  {check.check}
                </span>
                {check.message ? (
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    {check.message}
                  </span>
                ) : null}
              </span>
              <span
                className={cn(
                  "w-20 text-[13px]",
                  TONE_TEXT[CHECK_TONE[check.status]],
                )}
              >
                {CHECK_STATUS_LABELS[check.status]}
              </span>
              <span className="w-16 text-right font-mono text-xs tabular-nums text-muted-foreground">
                {formatLatency(check.latencyMs)}
              </span>
              <span className="hidden w-20 text-right text-xs text-muted-foreground sm:block">
                {check.lastOkAt ? (
                  <>
                    ok <Ago value={check.lastOkAt} suffix />
                  </>
                ) : (
                  <Ago value={check.sampledAt} suffix />
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </ConsoleSection>
  );
}

function LargestDatabases({
  engine,
  databases,
}: {
  engine: EngineInfo;
  databases: readonly { name: string; sizeBytes: number }[] | undefined;
}) {
  if (!databases) return null;
  const sorted = [...databases].sort((a, b) => b.sizeBytes - a.sizeBytes);
  const top = sorted[0]?.sizeBytes ?? 0;
  return (
    <ConsoleSection
      label="Largest databases"
      count={databases.length}
      actions={
        <Link
          href={`/engines/${engine.id}/databases`}
          className="text-xs text-muted-foreground hover:text-accent-strong"
        >
          All {databases.length}
        </Link>
      }
    >
      <ul className="flex flex-col divide-y divide-border/60">
        {sorted.slice(0, 6).map((database) => (
          <li key={database.name} className={TABLE_ROW}>
            <div className="grid h-10 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] items-center gap-4">
              <Link
                href={`/engines/${engine.id}/databases/${encodeURIComponent(database.name)}`}
                className={cn(ROW_LINK, "font-mono text-[13px]")}
              >
                {database.name}
              </Link>
              <Meter
                percent={top > 0 ? (database.sizeBytes / top) * 100 : 0}
                tone="good"
                label={`${database.name} size relative to the largest`}
              />
              <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                {formatBytes(database.sizeBytes)}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </ConsoleSection>
  );
}

const BUCKET_SORTS = ["name", "objects", "size", "created"] as const;
type BucketSort = (typeof BUCKET_SORTS)[number];
const BUCKET_ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_5rem_5.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_6rem_6rem_6rem]";

function Buckets() {
  const url = useUrlState();
  const buckets = useQuery(bucketsQuery, ALL, { intervalMs: SLOW_MS });
  const list = buckets.data ?? [];
  const query = url.get("q");
  const sort = parseSort<BucketSort>(url.get("sort"), BUCKET_SORTS, {
    key: "size",
    desc: true,
  });
  const filtered = list.filter((bucket) => matchesQuery(query, [bucket.name]));
  const sorted = sortRows(filtered, sort, (bucket, key) => {
    switch (key) {
      case "name":
        return bucket.name;
      case "objects":
        return bucket.objectCount;
      case "size":
        return bucket.totalSizeBytes;
      case "created":
        return Date.parse(bucket.creationDate);
    }
  });
  const onSort = (column: BucketSort) =>
    url.set({
      sort: formatSort(
        toggleSort(sort, column, ["objects", "size", "created"]),
      ),
    });

  return (
    <ConsoleSection label="Buckets" count={list.length || undefined}>
      <FilterBar
        primary
        compact
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search buckets"
        shown={filtered.length}
        total={list.length}
      />
      {sorted.length === 0 ? (
        <EmptyLine
          label={
            buckets.loading
              ? "Loading"
              : list.length === 0
                ? "No buckets"
                : "No matches"
          }
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(BUCKET_ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Bucket
            </SortHeader>
            <SortHeader
              column="objects"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Objects
            </SortHeader>
            <SortHeader column="size" sort={sort} onSort={onSort} align="end">
              Size
            </SortHeader>
            <SortHeader
              column="created"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Created
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((bucket) => (
              <li key={bucket.name} className={cn(BUCKET_ROW, "py-1.5")}>
                <span className="truncate font-mono text-[13px] text-accent-strong">
                  {bucket.name}
                </span>
                <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                  {formatCount(bucket.objectCount)}
                </span>
                <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                  {formatBytes(bucket.totalSizeBytes)}
                </span>
                <span className="hidden text-right text-xs text-muted-foreground md:block">
                  <Ago value={bucket.creationDate} suffix />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}

function EngineOverview() {
  const params = useParams<{ engine: string }>();
  const engine = engineById(params.engine);
  const platform = useQuery(platformQuery, ALL, { intervalMs: LIVE_MS });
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
  const buckets = useQuery(bucketsQuery, engine?.id === "s3" ? ALL : null, {
    intervalMs: SLOW_MS,
  });
  if (!engine) notFound();
  const stats = platform.data?.databases;

  let figures: Figure[] = [];
  let usage: { percent: number; label: string } | null = null;
  if (engine.id === "postgres" && stats?.postgres) {
    const s = stats.postgres;
    figures = [
      { label: "Connections", value: `${s.connections}/${s.maxConnections}` },
      { label: "Active", value: String(s.active) },
      { label: "Idle", value: String(s.idle), tone: "muted" },
      {
        label: "Idle in txn",
        value: String(s.idleInTransaction),
        tone: s.idleInTransaction > 0 ? "warning" : "muted",
      },
      {
        label: "Waiting",
        value: String(s.waiting),
        tone: s.waiting > 0 ? "warning" : "muted",
      },
    ];
    usage = { percent: s.usagePercent, label: "of max_connections" };
  } else if (engine.id === "mongodb" && stats?.mongodb) {
    const s = stats.mongodb;
    figures = [
      {
        label: "Connections",
        value: String(s.current),
        detail: `${s.available} available`,
      },
      { label: "Active", value: String(s.active) },
      {
        label: "Queued",
        value: String(s.queuedReaders + s.queuedWriters),
        tone: s.queuedReaders + s.queuedWriters > 0 ? "warning" : "muted",
        detail: `${s.queuedReaders} read · ${s.queuedWriters} write`,
      },
      { label: "Created", value: formatCount(s.totalCreated), tone: "muted" },
      {
        label: "Uptime",
        value: formatDurationSeconds(s.uptimeSeconds),
        tone: "muted",
      },
    ];
    usage = { percent: s.usagePercent, label: "of the connection ceiling" };
  } else if (engine.id === "redis" && stats?.redis) {
    const s = stats.redis;
    figures = [
      { label: "Clients", value: String(s.connectedClients) },
      {
        label: "Blocked",
        value: String(s.blockedClients),
        tone: s.blockedClients > 0 ? "warning" : "muted",
      },
      {
        label: "Memory",
        value: formatBytes(s.usedMemoryBytes),
        detail:
          s.maxMemoryBytes > 0
            ? `of ${formatBytes(s.maxMemoryBytes)}`
            : "no maxmemory",
      },
    ];
    usage =
      s.usagePercent !== null
        ? { percent: s.usagePercent, label: "of maxmemory" }
        : null;
  } else if (engine.id === "s3" && buckets.data) {
    figures = [
      { label: "Buckets", value: String(buckets.data.length) },
      {
        label: "Objects",
        value: formatCount(
          buckets.data.reduce((sum, bucket) => sum + bucket.objectCount, 0),
        ),
      },
      {
        label: "Stored",
        value: formatBytes(
          buckets.data.reduce((sum, bucket) => sum + bucket.totalSizeBytes, 0),
        ),
      },
    ];
  }

  return (
    <div className="flex flex-col gap-10">
      {figures.length > 0 ? (
        <div className="flex flex-col gap-4">
          <Figures figures={figures} />
          {usage ? (
            <div className="flex max-w-md items-center gap-3">
              <Meter percent={usage.percent} label={usage.label} />
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                {usage.percent.toFixed(1)}% {usage.label}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
      <Checks engine={engine} />
      {engine.id === "postgres" ? (
        <LargestDatabases engine={engine} databases={pg.data} />
      ) : null}
      {engine.id === "mongodb" ? (
        <LargestDatabases engine={engine} databases={mongo.data} />
      ) : null}
      {engine.id === "s3" ? <Buckets /> : null}
    </div>
  );
}

export default function EnginePage() {
  return (
    <Suspense>
      <EngineOverview />
    </Suspense>
  );
}
