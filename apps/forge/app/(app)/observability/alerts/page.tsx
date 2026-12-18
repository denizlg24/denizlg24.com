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
import type { ObservabilityAlert } from "@repo/schemas/cloud";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { BellOff } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Ago, Dot, TONE_TEXT, type Tone } from "@/components/marks";
import {
  isNotConfigured,
  LabelChips,
  NotConfigured,
} from "@/components/observability";
import {
  alertSeverity,
  isHeartbeat,
  matchersForLabels,
  silenceHref,
} from "@/lib/observability";
import { ALL, alertsQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const SORT_KEYS = ["name", "severity", "state", "started"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "state", desc: false };

type AlertStatus =
  | "firing"
  | "silenced"
  | "inhibited"
  | "heartbeat"
  | "pending";

const STATUS_LABEL: Record<AlertStatus, string> = {
  firing: "Firing",
  silenced: "Silenced",
  inhibited: "Inhibited",
  heartbeat: "Heartbeat",
  pending: "Unprocessed",
};
const STATUS_RANK: Record<AlertStatus, number> = {
  firing: 0,
  pending: 1,
  inhibited: 2,
  silenced: 3,
  heartbeat: 4,
};

function statusOf(alert: ObservabilityAlert): AlertStatus {
  if (isHeartbeat(alert)) return "heartbeat";
  if (alert.state === "unprocessed") return "pending";
  if (alert.state === "active") return "firing";
  return alert.silencedBy.length > 0 ? "silenced" : "inhibited";
}

function toneOf(alert: ObservabilityAlert): Tone {
  const status = statusOf(alert);
  if (status === "firing") {
    return alertSeverity(alert) === "critical" ? "critical" : "warning";
  }
  if (status === "pending") return "info";
  return "muted";
}

const SEVERITY_RANK: Record<string, number> = { page: 0, warn: 1 };

function sortValue(alert: ObservabilityAlert, key: SortKey) {
  switch (key) {
    case "name":
      return alert.name;
    case "severity":
      return SEVERITY_RANK[alert.severity ?? ""] ?? 2;
    case "state":
      return STATUS_RANK[statusOf(alert)] * 1e13 - Date.parse(alert.startsAt);
    case "started":
      return Date.parse(alert.startsAt);
  }
}

const ROW =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_5rem_6rem_5rem_5.5rem]";

function AlertsList() {
  const url = useUrlState();
  const alerts = useQuery(alertsQuery, ALL, { intervalMs: 15_000 });

  if (!alerts.data) {
    if (isNotConfigured(alerts)) {
      return <NotConfigured service="Alertmanager" message={alerts.error} />;
    }
    if (alerts.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure error={alerts.error} onRetry={() => void alerts.reload()} />
    );
  }

  const rows = alerts.data.alerts;
  const query = url.get("q");
  const statuses = url.getAll("status");
  const severities = url.getAll("severity");
  const names = url.getAll("name");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const filtered = rows.filter(
    (alert) =>
      (statuses.length === 0 || statuses.includes(statusOf(alert))) &&
      (severities.length === 0 ||
        severities.includes(alert.severity ?? "none")) &&
      (names.length === 0 || names.includes(alert.name)) &&
      matchesQuery(query, [
        alert.name,
        alert.summary,
        ...Object.entries(alert.labels).map(([k, v]) => `${k}=${v}`),
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["started"])) });
  const count = (predicate: (alert: ObservabilityAlert) => boolean) =>
    rows.filter(predicate).length;
  const severityValues = [
    ...new Set(rows.map((alert) => alert.severity ?? "none")),
  ].sort((a, b) => (SEVERITY_RANK[a] ?? 2) - (SEVERITY_RANK[b] ?? 2));
  const nameValues = [...new Set(rows.map((alert) => alert.name))].sort();

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search alerts and labels"
        shown={filtered.length}
        total={rows.length}
        facets={[
          {
            key: "status",
            label: "State",
            options: (Object.keys(STATUS_LABEL) as AlertStatus[])
              .filter((status) =>
                rows.some((alert) => statusOf(alert) === status),
              )
              .map((status) => ({
                value: status,
                label: STATUS_LABEL[status],
                hint: count((alert) => statusOf(alert) === status),
              })),
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
          {
            key: "severity",
            label: "Severity",
            options: severityValues.map((severity) => ({
              value: severity,
              label: severity,
              icon: (
                <Dot
                  tone={
                    severity === "page"
                      ? "critical"
                      : severity === "none"
                        ? "muted"
                        : "warning"
                  }
                />
              ),
              hint: count((alert) => (alert.severity ?? "none") === severity),
            })),
            selected: severities,
            onChange: (value) => url.set({ severity: value }),
          },
          ...(nameValues.length > 1
            ? [
                {
                  key: "name",
                  label: "Alert",
                  options: nameValues.map((name) => ({
                    value: name,
                    label: name,
                    hint: count((alert) => alert.name === name),
                  })),
                  selected: names,
                  onChange: (value: string[]) => url.set({ name: value }),
                },
              ]
            : []),
        ]}
      />

      {sorted.length === 0 ? (
        <EmptyLine label={rows.length === 0 ? "No alerts" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Alert
            </SortHeader>
            <SortHeader
              column="severity"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Severity
            </SortHeader>
            <SortHeader column="state" sort={sort} onSort={onSort}>
              State
            </SortHeader>
            <SortHeader
              column="started"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Since
            </SortHeader>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((alert) => {
              const status = statusOf(alert);
              const tone = toneOf(alert);
              return (
                <li key={alert.fingerprint} className={TABLE_ROW}>
                  <div className={cn(ROW, "py-2")}>
                    <span className="flex min-w-0 items-start gap-2.5">
                      <Dot
                        tone={tone}
                        pulse={status === "firing" && tone === "critical"}
                        className="mt-1.5"
                      />
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="shrink-0 text-[13px] font-medium text-accent-strong">
                            {alert.name}
                          </span>
                          {alert.summary !== alert.name ? (
                            <span className="truncate text-xs text-muted-foreground">
                              {alert.summary}
                            </span>
                          ) : null}
                        </span>
                        <LabelChips
                          labels={alert.labels}
                          omit={["alertname", "severity"]}
                        />
                        {alert.annotations.description ? (
                          <span className="text-xs text-muted-foreground">
                            {alert.annotations.description}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="hidden font-mono text-xs text-muted-foreground md:block">
                      {alert.severity ?? "—"}
                    </span>
                    <span className={cn("text-[13px]", TONE_TEXT[tone])}>
                      {status === "silenced" ? (
                        <Link
                          href={`/observability/alerts/silences?q=${encodeURIComponent(alert.silencedBy[0] ?? "")}`}
                          className="underline-offset-4 hover:underline"
                        >
                          {STATUS_LABEL[status]}
                        </Link>
                      ) : (
                        STATUS_LABEL[status]
                      )}
                    </span>
                    <span className="hidden text-right text-xs text-muted-foreground md:block">
                      <Ago value={alert.startsAt} />
                    </span>
                    <span className="col-span-2 flex justify-start pl-[1.125rem] md:col-span-1 md:justify-end md:pl-0">
                      {status !== "silenced" && status !== "inhibited" ? (
                        <Link
                          href={silenceHref(
                            matchersForLabels(alert.labels),
                            `${alert.name} acknowledged`,
                          )}
                          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
                        >
                          <BellOff className="size-3.5" />
                          Silence
                        </Link>
                      ) : null}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function AlertsPage() {
  return (
    <Suspense>
      <AlertsList />
    </Suspense>
  );
}
