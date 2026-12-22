"use client";

import { formatBytes, formatPercent } from "@repo/cloud-ui/format";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  Figures,
  LoadFailure,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { useNow } from "@repo/console/use-now";
import { useUrlState } from "@repo/console/use-url-state";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import {
  Ago,
  CHECK_TONE,
  CONDITION_TONE,
  Dot,
  fillTone,
  formatLatency,
  formatUptime,
  MetaList,
  Meter,
} from "@/components/marks";
import { RangePicker, rangeHours } from "@/components/range-picker";
import { Sparkline } from "@/components/sparkline";
import { attentionItems } from "@/lib/attention";
import { containerCondition, mergeContainers } from "@/lib/containers";
import { ENGINES, engineHealthRows, engineStatus } from "@/lib/engines";
import {
  CHECK_STATUS_LABELS,
  healthRowsFromChecks,
  healthRowsFromSnapshot,
  worstStatus,
} from "@/lib/health";
import {
  ALL,
  agentQuery,
  alertsQuery,
  checksQuery,
  HOST_SERIES,
  hostHistoryQuery,
  LIVE_MS,
  platformContainersQuery,
  platformQuery,
  snapshotQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

function OverviewSkeleton() {
  return (
    <ConsolePage>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-3 w-96" />
      </div>
      <div className="flex flex-wrap gap-12">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-8 w-20" />
          </div>
        ))}
      </div>
      <Skeleton className="h-40 w-full" />
    </ConsolePage>
  );
}

function Overview() {
  const url = useUrlState();
  const hours = rangeHours(url.get("range"));
  const now = useNow(30_000);
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const platform = useQuery(platformQuery, ALL, { intervalMs: LIVE_MS });
  const platformContainers = useQuery(platformContainersQuery, ALL, {
    intervalMs: LIVE_MS,
  });
  const snapshot = useQuery(snapshotQuery, ALL, { intervalMs: LIVE_MS });
  const checks = useQuery(checksQuery, ALL, { intervalMs: 30_000 });
  const alerts = useQuery(alertsQuery, ALL, { intervalMs: 30_000 });
  const history = useQuery(hostHistoryQuery, String(hours), {
    intervalMs: 60_000,
  });

  if (!agent.data && !platform.data) {
    if (agent.loading || platform.loading) return <OverviewSkeleton />;
    return (
      <ConsolePage>
        <LoadFailure
          error={agent.error ?? platform.error}
          onRetry={() => {
            void agent.reload();
            void platform.reload();
          }}
        />
      </ConsolePage>
    );
  }

  const snap = agent.data?.agent ?? null;
  const host = snap?.host ?? null;
  const system = host?.system ?? null;
  const cpu = host?.cpu ?? platform.data?.cpu ?? null;
  const memory = host?.memory ?? platform.data?.memory ?? null;
  const containers = mergeContainers(
    snap?.containers ?? null,
    platformContainers.data ?? null,
  );
  const running = containers.filter(
    (container) => containerCondition(container) === "running",
  ).length;
  const healthRows = snapshot.data?.snapshot
    ? healthRowsFromSnapshot(snapshot.data.snapshot)
    : checks.data
      ? healthRowsFromChecks(checks.data)
      : [];
  const overall = worstStatus(healthRows);
  const filesystems = [...(host?.filesystems ?? [])].sort(
    (a, b) => b.usagePercent - a.usagePercent,
  );
  const fullest = filesystems[0] ?? null;
  const attention = attentionItems({
    host,
    containers,
    health: healthRows,
    alerts: alerts.data?.alerts ?? [],
  });
  const pressure = host?.pressure ?? null;
  const series = (name: string) =>
    history.data?.series.find((entry) => entry.name === name)?.points ?? [];
  const busiest = [...containers]
    .filter((container) => container.cpuPercent !== null)
    .sort((a, b) => (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0))
    .slice(0, 6);

  return (
    <ConsolePage>
      <ConsoleTitle
        title={system?.hostname ?? "forge"}
        meta={
          <MetaList
            items={[
              system?.model ? <span key="model">{system.model}</span> : null,
              system?.cpuModel ? (
                <span key="cpu">{system.cpuModel}</span>
              ) : null,
              system?.kernel ? <span key="kernel">{system.kernel}</span> : null,
              system?.bootedAt ? (
                <span key="uptime">
                  up {formatUptime(system.bootedAt, now)}
                </span>
              ) : null,
              <span key="sampled">
                sampled{" "}
                <Ago
                  value={snap?.timestamp ?? platform.data?.timestamp}
                  suffix
                />
              </span>,
            ]}
          />
        }
      />

      <Figures
        figures={[
          {
            label: "Health",
            value: CHECK_STATUS_LABELS[overall],
            tone:
              overall === "ok"
                ? "good"
                : overall === "unknown"
                  ? "muted"
                  : overall === "down"
                    ? "critical"
                    : "warning",
            href: "/health",
            detail: `${healthRows.length} checks`,
          },
          {
            label: "CPU",
            value: formatPercent(cpu?.usagePercent),
            detail: cpu
              ? `${cpu.cores} cores · load ${cpu.load1.toFixed(2)}`
              : undefined,
          },
          {
            label: "Memory",
            value: formatPercent(memory?.usagePercent),
            tone:
              fillTone(memory?.usagePercent, 90, 97) === "good"
                ? "default"
                : fillTone(memory?.usagePercent, 90, 97) === "critical"
                  ? "critical"
                  : "warning",
            detail: memory
              ? `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes)}`
              : undefined,
          },
          {
            label: "Containers",
            value: `${running}/${containers.length}`,
            href: "/containers",
            detail: "running",
          },
          {
            label: "Fullest disk",
            value: fullest ? formatPercent(fullest.usagePercent) : "—",
            tone: fullest && fullest.usagePercent >= 85 ? "warning" : "default",
            href: "/storage",
            detail: fullest?.mount,
          },
        ]}
      />

      <ConsoleSection label="Attention" count={attention.length || undefined}>
        {attention.length === 0 ? (
          <EmptyLine label="Nothing needs a look" />
        ) : (
          <ul className="flex flex-col divide-y divide-border/60 border-y border-border/60">
            {attention.map((item) => (
              <li key={item.id} className={TABLE_ROW}>
                <div className="flex min-h-10 items-center gap-3 py-1.5">
                  <Dot
                    tone={item.severity === "critical" ? "critical" : "warning"}
                    pulse={item.severity === "critical"}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <Link href={item.href} className={ROW_LINK}>
                      {item.title}
                    </Link>
                    {item.detail ? (
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {item.detail}
                      </span>
                    ) : null}
                  </span>
                  <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
                </div>
              </li>
            ))}
          </ul>
        )}
      </ConsoleSection>

      <ConsoleSection
        label="Load"
        actions={
          <RangePicker
            value={hours}
            onChange={(next) => url.set({ range: String(next) })}
          />
        }
      >
        <div className="grid gap-x-10 gap-y-8 md:grid-cols-3">
          {[
            {
              key: "cpu",
              label: "CPU",
              points: series(HOST_SERIES.cpu),
              max: 100,
              current: formatPercent(cpu?.usagePercent),
              format: (value: number) => `${value.toFixed(1)}%`,
            },
            {
              key: "memory",
              label: "Memory",
              points: series(HOST_SERIES.memory),
              max: 100,
              current: formatPercent(memory?.usagePercent),
              format: (value: number) => `${value.toFixed(1)}%`,
            },
            {
              key: "load",
              label: "Load 1m",
              points: series(HOST_SERIES.load),
              max: cpu?.cores,
              current: cpu ? cpu.load1.toFixed(2) : "—",
              format: (value: number) => value.toFixed(2),
            },
          ].map((chart) => (
            <div key={chart.key} className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {chart.label}
                </span>
                <span className="font-mono text-[13px] tabular-nums text-accent-strong">
                  {chart.current}
                </span>
              </div>
              <Sparkline
                label={`${chart.label} over ${hours} hours`}
                points={chart.points}
                max={chart.max}
                format={chart.format}
              />
            </div>
          ))}
        </div>
        {pressure ? (
          <dl className="flex flex-wrap gap-x-10 gap-y-2 pt-2 text-xs">
            {(["cpu", "memory", "io"] as const).map((resource) => {
              const value = pressure[resource];
              return (
                <div key={resource} className="flex items-baseline gap-2">
                  <dt className="text-muted-foreground">
                    {resource === "io"
                      ? "IO"
                      : resource === "cpu"
                        ? "CPU"
                        : "Memory"}{" "}
                    stall
                  </dt>
                  <dd className="font-mono tabular-nums text-accent-strong">
                    {value
                      ? `${value.some.avg10.toFixed(1)}% · ${value.some.avg300.toFixed(1)}% 5m`
                      : "—"}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : null}
      </ConsoleSection>

      <div className="grid gap-10 lg:grid-cols-2">
        <ConsoleSection
          label="Filesystems"
          count={filesystems.length || undefined}
          actions={
            <Link
              href="/storage"
              className="text-xs text-muted-foreground hover:text-accent-strong"
            >
              Storage
            </Link>
          }
        >
          {filesystems.length === 0 ? (
            <EmptyLine label="No filesystems reported" />
          ) : (
            <ul className="flex flex-col gap-3">
              {filesystems.slice(0, 6).map((filesystem) => (
                <li key={filesystem.mount} className="flex flex-col gap-1.5">
                  <div className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className="truncate font-mono text-accent-strong">
                      {filesystem.mount}
                    </span>
                    <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                      {formatBytes(filesystem.freeBytes)} free ·{" "}
                      {Math.round(filesystem.usagePercent)}%
                    </span>
                  </div>
                  <Meter
                    percent={filesystem.usagePercent}
                    tone={fillTone(filesystem.usagePercent, 85, 95)}
                    label={`${filesystem.mount} usage`}
                  />
                </li>
              ))}
            </ul>
          )}
        </ConsoleSection>

        <ConsoleSection
          label="Engines"
          actions={
            <Link
              href="/engines"
              className="text-xs text-muted-foreground hover:text-accent-strong"
            >
              All engines
            </Link>
          }
        >
          <ul className="flex flex-col divide-y divide-border/60">
            {ENGINES.map((engine) => {
              const status = engineStatus(engine, healthRows);
              const rows = engineHealthRows(engine, healthRows);
              const latency = Math.max(
                0,
                ...rows.map((row) => row.latencyMs ?? 0),
              );
              return (
                <li key={engine.id} className={TABLE_ROW}>
                  <div className="flex h-9 items-center gap-3">
                    <Dot tone={CHECK_TONE[status]} />
                    <Link href={`/engines/${engine.id}`} className={ROW_LINK}>
                      {engine.label}
                    </Link>
                    <span className="flex-1" />
                    <span
                      className={cn(
                        "text-xs",
                        status === "ok"
                          ? "text-muted-foreground"
                          : "text-accent-strong",
                      )}
                    >
                      {CHECK_STATUS_LABELS[status]}
                    </span>
                    <span className="w-14 text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {rows.length > 0 ? formatLatency(latency) : "—"}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </ConsoleSection>
      </div>

      <ConsoleSection
        label="Busiest containers"
        actions={
          <Link
            href="/containers?sort=-cpu"
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            All {containers.length}
          </Link>
        }
      >
        {busiest.length === 0 ? (
          <EmptyLine label="No container metrics" />
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {busiest.map((container) => (
              <li key={container.id} className={TABLE_ROW}>
                <div className="grid h-9 grid-cols-[minmax(0,1fr)_4rem_5rem] items-center gap-4 sm:grid-cols-[minmax(0,1fr)_8rem_4rem_5rem]">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot tone={CONDITION_TONE[containerCondition(container)]} />
                    <Link
                      href={`/containers/${encodeURIComponent(container.id)}`}
                      className={ROW_LINK}
                    >
                      {container.name}
                    </Link>
                  </span>
                  <span className="hidden truncate text-xs text-muted-foreground sm:block">
                    {container.project ?? container.role}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-accent-strong">
                    {formatPercent(container.cpuPercent)}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                    {container.memoryBytes === null
                      ? "—"
                      : formatBytes(container.memoryBytes)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </ConsoleSection>
    </ConsolePage>
  );
}

export default function OverviewPage() {
  return (
    <Suspense fallback={<OverviewSkeleton />}>
      <Overview />
    </Suspense>
  );
}
