"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  ROW_LINK,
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
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Dot, healthText } from "@/components/health";
import {
  type IncidentRow,
  type IncidentSource,
  type IncidentState,
  incidentDuration,
  incidentSourceLabels,
  incidentStateHealth,
  incidentStateLabels,
  type ServiceRow,
  span,
  type Verdict,
} from "@/lib/admin-rows";
import { Ago } from "./ago";
import { incidentHref } from "./links";

const PAGE_SIZE = 50;
const SORT_KEYS = ["title", "state", "source", "duration", "started"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "started", desc: true };
const STATES: readonly IncidentState[] = [
  "open",
  "acknowledged",
  "recovering",
  "resolved",
];
const SOURCES: readonly IncidentSource[] = ["auto", "manual", "betterstack"];
const VERDICTS: readonly Verdict[] = ["transient", "operational", "code"];
const NONE = "none";

const ROW =
  "grid min-h-10 grid-cols-[minmax(0,1fr)_6.5rem_4.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,2fr)_7rem_6.5rem_6rem_5rem_4.5rem]";

export const verdictTone: Record<Verdict, string> = {
  transient: "text-muted-foreground",
  operational: "text-status-warning",
  code: "text-status-critical",
};

export function IncidentsView({
  incidents,
  services,
}: {
  incidents: IncidentRow[];
  services: ServiceRow[];
}) {
  const url = useUrlState();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const now = Date.now();
  const query = url.get("q");
  const states = url.getAll("state");
  const sources = url.getAll("source");
  const serviceIds = url.getAll("service");
  const verdicts = url.getAll("verdict");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const name = (id: string) =>
    services.find((service) => service.id === id)?.name ?? id;

  const filtered = incidents.filter(
    (incident) =>
      (states.length === 0 || states.includes(incident.state)) &&
      (sources.length === 0 || sources.includes(incident.source)) &&
      (serviceIds.length === 0 ||
        serviceIds.some((id) => incident.serviceIds.includes(id))) &&
      (verdicts.length === 0 || verdicts.includes(incident.verdict ?? NONE)) &&
      matchesQuery(query, [
        incident.title,
        incident.id,
        incident.cause,
        ...incident.serviceIds.map(name),
      ]),
  );
  const sorted = sortRows(filtered, sort, (incident, key) => {
    switch (key) {
      case "title":
        return incident.title;
      case "state":
        return STATES.indexOf(incident.state);
      case "source":
        return incident.source;
      case "duration":
        return incidentDuration(incident, now);
      case "started":
        return Date.parse(incident.startedAt);
    }
  });
  const shown = sorted.slice(0, limit);
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["started", "duration"])),
    });
  const open = incidents.filter((incident) => incident.state !== "resolved");
  const counted = <T extends string>(
    values: readonly T[],
    pick: (incident: IncidentRow) => string,
    label: (value: T) => string,
  ) =>
    values
      .filter((value) => incidents.some((incident) => pick(incident) === value))
      .map((value) => ({
        value,
        label: label(value),
        hint: incidents.filter((incident) => pick(incident) === value).length,
      }));
  const seenServices = [
    ...new Set(incidents.flatMap((incident) => incident.serviceIds)),
  ];

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Incidents"
        meta={
          <>
            <span>{open.length} open</span>
            <span>· {incidents.length} latest</span>
          </>
        }
        actions={
          <Button asChild size="sm">
            <Link href="/admin/incidents/new">
              <Plus />
              New incident
            </Link>
          </Button>
        }
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          url.set({ q: value });
        }}
        placeholder="Search incidents"
        shown={filtered.length}
        total={incidents.length}
        facets={[
          {
            key: "state",
            label: "State",
            options: STATES.map((state) => ({
              value: state,
              label: incidentStateLabels[state],
              icon: <Dot status={incidentStateHealth[state]} />,
              hint: incidents.filter((incident) => incident.state === state)
                .length,
            })),
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
          {
            key: "source",
            label: "Source",
            options: counted(
              SOURCES,
              (incident) => incident.source,
              (value) => incidentSourceLabels[value],
            ),
            selected: sources,
            onChange: (value) => url.set({ source: value }),
          },
          {
            key: "service",
            label: "Service",
            options: seenServices.map((id) => ({
              value: id,
              label: name(id),
              keywords: [id],
              hint: incidents.filter((incident) =>
                incident.serviceIds.includes(id),
              ).length,
            })),
            selected: serviceIds,
            onChange: (value) => url.set({ service: value }),
          },
          {
            key: "verdict",
            label: "Verdict",
            options: counted(
              [...VERDICTS, NONE],
              (incident) => incident.verdict ?? NONE,
              (value) => (value === NONE ? "None" : value),
            ),
            selected: verdicts,
            onChange: (value) => url.set({ verdict: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine
          label={incidents.length === 0 ? "No incidents" : "No matches"}
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="title" sort={sort} onSort={onSort}>
              Incident
            </SortHeader>
            <SortHeader column="state" sort={sort} onSort={onSort}>
              State
            </SortHeader>
            <SortHeader
              column="source"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Source
            </SortHeader>
            <span className="hidden text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground md:block">
              Verdict
            </span>
            <SortHeader
              column="duration"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Duration
            </SortHeader>
            <SortHeader
              column="started"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Started
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {shown.map((incident) => (
              <li key={incident.id} className={TABLE_ROW}>
                <div className={cn(ROW, "py-1.5")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot status={incidentStateHealth[incident.state]} />
                    <span className="flex min-w-0 flex-col">
                      <Link
                        href={incidentHref(incident.id)}
                        className={ROW_LINK}
                      >
                        {incident.title}
                      </Link>
                      <span className="truncate text-xs text-muted-foreground">
                        {incident.serviceIds.length
                          ? incident.serviceIds.map(name).join(", ")
                          : "No service"}
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn(
                      "text-[13px]",
                      incident.state === "resolved"
                        ? "text-muted-foreground"
                        : healthText[incidentStateHealth[incident.state]],
                    )}
                  >
                    {incidentStateLabels[incident.state]}
                  </span>
                  <span className="hidden text-xs text-muted-foreground md:block">
                    {incidentSourceLabels[incident.source]}
                  </span>
                  <span
                    className={cn(
                      "hidden font-mono text-xs md:block",
                      incident.verdict
                        ? verdictTone[incident.verdict]
                        : "text-muted-foreground",
                    )}
                  >
                    {incident.verdict ?? "—"}
                  </span>
                  <span
                    suppressHydrationWarning
                    className="hidden text-right text-xs tabular-nums text-muted-foreground md:block"
                  >
                    {span(incidentDuration(incident, now))}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    <Ago value={incident.startedAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {sorted.length > shown.length ? (
            <div className="flex justify-center border-t pt-4">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
              >
                Show {Math.min(PAGE_SIZE, sorted.length - shown.length)} more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </ConsolePage>
  );
}
