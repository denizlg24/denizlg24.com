"use client";

import {
  type EnvoyDayStatus,
  type EnvoyStatusStats,
  envoyStatusStatsSchema,
} from "@repo/schemas/envoy";
import { Badge } from "@repo/ui/badge";
import { Activity, Database, GitFork, HardDrive } from "lucide-react";
import { useEffect, useState } from "react";

const SERVICE_META = {
  database: { label: "PostgreSQL", icon: Database },
  storage: { label: "Deniz Cloud S3", icon: HardDrive },
  github: { label: "GitHub OAuth", icon: GitFork },
} as const;

const DAY_TONE: Record<EnvoyDayStatus, string> = {
  operational: "bg-status-good",
  degraded: "bg-status-warning",
  down: "bg-status-critical",
  "no-data": "bg-muted",
};

export function ApiStatusComponent() {
  const [stats, setStats] = useState<EnvoyStatusStats>();
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const response = await fetch("/api/status/stats");
        if (!response.ok) return;
        const parsed = envoyStatusStatsSchema.safeParse(await response.json());
        if (active && parsed.success) setStats(parsed.data);
      } catch {
        // Status is supplemental; the rest of the page remains fully usable.
      } finally {
        if (active) setSettled(true);
      }
    };

    void load();
    const interval = window.setInterval(() => void load(), 60_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const healthy = stats?.currentStatus?.healthy;
  const timeline = stats?.timeline.slice(-45) ?? [];

  return (
    <section
      id="status"
      className="bg-surface px-4 py-16 sm:px-8 lg:px-14 lg:py-20"
    >
      <div className="flex flex-col gap-5 border-b-2 border-foreground pb-7 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-medium">Live infrastructure</p>
          <h2 className="mt-1 text-4xl leading-none font-extrabold tracking-[-0.035em] sm:text-5xl">
            Service status
          </h2>
        </div>
        {!settled ? (
          <Badge
            variant="outline"
            className="gap-2 bg-background px-3 py-1.5 text-sm"
          >
            <span className="size-2 animate-pulse rounded-full bg-muted-foreground" />
            Checking
          </Badge>
        ) : healthy === true ? (
          <Badge
            variant="outline"
            className="gap-2 bg-background px-3 py-1.5 text-sm"
          >
            <span className="size-2 rounded-full bg-status-good" />
            All systems operational
          </Badge>
        ) : healthy === false ? (
          <Badge
            variant="outline"
            className="gap-2 bg-background px-3 py-1.5 text-sm"
          >
            <span className="size-2 rounded-full bg-status-critical" />
            Service disruption
          </Badge>
        ) : (
          <Badge
            variant="outline"
            className="gap-2 bg-background px-3 py-1.5 text-sm"
          >
            <span className="size-2 rounded-full bg-muted" />
            No recent data
          </Badge>
        )}
      </div>

      <div className="grid border-b md:grid-cols-3">
        {(
          Object.entries(SERVICE_META) as [
            keyof typeof SERVICE_META,
            (typeof SERVICE_META)[keyof typeof SERVICE_META],
          ][]
        ).map(([key, { icon: Icon, label }]) => {
          const service = stats?.currentStatus?.services[key];
          return (
            <div
              key={key}
              className="flex items-center gap-3 border-b py-5 md:border-r md:border-b-0 md:px-5 md:first:pl-0 md:last:border-r-0"
            >
              <Icon className="size-4 text-muted-foreground" />
              <span className="font-semibold">{label}</span>
              <span
                className={`ml-auto size-2 rounded-full ${
                  service
                    ? service.healthy
                      ? "bg-status-good"
                      : "bg-status-critical"
                    : "bg-muted"
                }`}
              />
              <span className="w-14 text-right font-mono text-sm">
                {service?.responseTime == null
                  ? "—"
                  : `${service.responseTime}ms`}
              </span>
            </div>
          );
        })}
      </div>

      <div className="grid gap-10 pt-8 lg:grid-cols-[1fr_auto] lg:items-end">
        <div>
          <div className="mb-3 flex items-center justify-between text-sm">
            <span>Recent availability</span>
            <span>
              {timeline.length ? `${timeline.length} days` : "No data"}
            </span>
          </div>
          <div className="flex h-9 gap-1">
            {timeline.length ? (
              timeline.map((day) => (
                <span
                  key={day.date}
                  className={`min-w-1 flex-1 rounded-sm ${DAY_TONE[day.status]}`}
                  title={`${day.date}: ${day.status}`}
                />
              ))
            ) : (
              <div className="w-full rounded-sm bg-muted/70" />
            )}
          </div>
        </div>

        <dl className="grid grid-cols-3 gap-5 sm:gap-12">
          <div>
            <dt className="text-sm">90d uptime</dt>
            <dd className="mt-1 text-2xl font-extrabold tabular-nums sm:text-3xl">
              {stats?.uptime == null ? "—" : `${stats.uptime}%`}
            </dd>
          </div>
          <div>
            <dt className="text-sm">24h requests</dt>
            <dd className="mt-1 text-2xl font-extrabold tabular-nums sm:text-3xl">
              {stats?.totalRequests24h?.toLocaleString() ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="text-sm">Avg response</dt>
            <dd className="mt-1 flex items-center gap-2 text-2xl font-extrabold tabular-nums sm:text-3xl">
              <Activity className="size-4 text-file" />
              {stats?.avgResponseTime == null
                ? "—"
                : `${stats.avgResponseTime}ms`}
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
