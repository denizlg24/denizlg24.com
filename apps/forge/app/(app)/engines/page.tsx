"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import {
  ConsolePage,
  ConsoleTitle,
  MetaDot,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import {
  CHECK_TONE,
  Dot,
  formatLatency,
  Meter,
  TONE_TEXT,
} from "@/components/marks";
import { summarizeEngine } from "@/lib/engine-summary";
import { ENGINES, engineHealthRows, engineStatus } from "@/lib/engines";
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

const ROW =
  "grid min-h-12 grid-cols-[minmax(0,1fr)_5.5rem_5rem] items-center gap-x-6 md:grid-cols-[minmax(0,1.3fr)_6rem_5rem_minmax(0,1fr)_6rem_7rem]";

export default function EnginesPage() {
  const platform = useQuery(platformQuery, ALL, { intervalMs: LIVE_MS });
  const pg = useQuery(pgDatabasesQuery, ALL, { intervalMs: SLOW_MS });
  const mongo = useQuery(mongoDatabasesQuery, ALL, { intervalMs: SLOW_MS });
  const buckets = useQuery(bucketsQuery, ALL, { intervalMs: SLOW_MS });
  const { rows, source } = useHealthRows();
  const healthy = ENGINES.filter(
    (engine) => engineStatus(engine, rows) === "ok",
  ).length;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Engines"
        meta={
          <>
            <span>
              {healthy}/{ENGINES.length} healthy
            </span>
            {source ? (
              <>
                <MetaDot />
                <span>
                  {source === "sentinel"
                    ? "forge-health"
                    : "control plane checks"}
                </span>
              </>
            ) : null}
          </>
        }
      />
      <div className="flex flex-col">
        <div
          className={cn(
            ROW,
            "h-8 min-h-0 border-b text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase",
          )}
        >
          <span>Engine</span>
          <span>Status</span>
          <span className="text-right">Latency</span>
          <span className="hidden md:block">Connections</span>
          <span className="hidden text-right md:block">Data</span>
          <span className="hidden text-right md:block">Holds</span>
        </div>
        <ul className="flex flex-col divide-y divide-border/60">
          {ENGINES.map((engine) => {
            const status = engineStatus(engine, rows);
            const checks = engineHealthRows(engine, rows);
            const failing = checks.find((check) => check.status !== "ok");
            const summary = summarizeEngine(engine.id, {
              platform: platform.data ?? null,
              pg: pg.data ?? null,
              mongo: mongo.data ?? null,
              buckets: buckets.data ?? null,
            });
            const connections = summary.connections;
            const percent = connections?.max
              ? (connections.used / connections.max) * 100
              : null;
            return (
              <li key={engine.id} className={TABLE_ROW}>
                <div className={cn(ROW, "py-2")}>
                  <span className="flex min-w-0 items-center gap-3">
                    <Dot tone={CHECK_TONE[status]} pulse={status === "down"} />
                    <span className="flex min-w-0 flex-col">
                      <Link href={`/engines/${engine.id}`} className={ROW_LINK}>
                        {engine.label}
                      </Link>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {failing?.message ??
                          summary.note ??
                          checks.map((check) => check.check).join(" · ")}
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn("text-[13px]", TONE_TEXT[CHECK_TONE[status]])}
                  >
                    {CHECK_STATUS_LABELS[status]}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                    {checks.length > 0
                      ? formatLatency(
                          Math.max(
                            ...checks.map((check) => check.latencyMs ?? 0),
                          ),
                        )
                      : "—"}
                  </span>
                  <span className="hidden min-w-0 flex-col gap-1.5 md:flex">
                    {connections ? (
                      <>
                        <span className="font-mono text-xs tabular-nums text-accent-strong">
                          {connections.used}
                          {connections.max ? (
                            <span className="text-muted-foreground">
                              {" "}
                              / {connections.max}
                            </span>
                          ) : null}
                        </span>
                        {percent !== null ? (
                          <Meter
                            percent={percent}
                            label={`${engine.label} connections`}
                          />
                        ) : null}
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </span>
                  <span className="hidden text-right font-mono text-xs tabular-nums text-accent-strong md:block">
                    {summary.dataBytes === null
                      ? "—"
                      : formatBytes(summary.dataBytes)}
                  </span>
                  <span className="hidden text-right text-xs text-muted-foreground md:block">
                    {summary.containers
                      ? `${summary.containers.count} ${summary.containers.noun}`
                      : "—"}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </ConsolePage>
  );
}
