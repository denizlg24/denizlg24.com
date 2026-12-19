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
import { cn } from "@repo/ui/utils";
import { EyeOff } from "lucide-react";
import Link from "next/link";
import { Dot, healthText } from "@/components/health";
import { type ServiceRow, span } from "@/lib/admin-rows";
import { healthLabels } from "@/lib/health";
import type { Health } from "@/lib/model";
import { Ago } from "./ago";
import { serviceHref } from "./links";

const SORT_KEYS = ["name", "group", "status", "latency", "checked"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "status", desc: false };
const STATUS_RANK: Record<Health, number> = {
  down: 0,
  degraded: 1,
  unknown: 2,
  maintenance: 3,
  operational: 4,
};
const STATUSES = Object.keys(STATUS_RANK) as Health[];

const ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_5.5rem_3rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_6.5rem_5rem_4rem]";

function sortValue(
  service: ServiceRow,
  key: SortKey,
  order: Map<string, number>,
): string | number | null {
  switch (key) {
    case "name":
      return service.name;
    case "group":
      return `${service.group}\u0000${String(order.get(service.id) ?? 0).padStart(4, "0")}`;
    case "status":
      return (
        STATUS_RANK[service.status] * 10_000 + (order.get(service.id) ?? 0)
      );
    case "latency":
      return service.latencyMs;
    case "checked":
      return service.checkedAt ? Date.parse(service.checkedAt) : null;
  }
}

export function ServicesView({ services }: { services: ServiceRow[] }) {
  const url = useUrlState();
  const query = url.get("q");
  const statuses = url.getAll("status");
  const groups = url.getAll("group");
  const visibility = url.getAll("visibility");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const order = new Map(services.map((service, index) => [service.id, index]));

  const filtered = services.filter(
    (service) =>
      (statuses.length === 0 || statuses.includes(service.status)) &&
      (groups.length === 0 || groups.includes(service.group)) &&
      (visibility.length === 0 ||
        visibility.includes(service.visible ? "shown" : "hidden")) &&
      matchesQuery(query, [
        service.name,
        service.id,
        service.group,
        service.description,
        ...service.evidence.map((item) => item.detail),
      ]),
  );
  const sorted = sortRows(filtered, sort, (service, key) =>
    sortValue(service, key, order),
  );
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["latency", "checked"])),
    });
  const count = (pick: (service: ServiceRow) => string, value: string) =>
    services.filter((service) => pick(service) === value).length;
  const shownCount = services.filter((service) => service.visible).length;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Services"
        meta={
          <>
            <span>{shownCount} shown</span>
            {services.length > shownCount ? (
              <span>· {services.length - shownCount} hidden</span>
            ) : null}
          </>
        }
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search services"
        shown={filtered.length}
        total={services.length}
        facets={[
          {
            key: "status",
            label: "Status",
            options: STATUSES.filter((status) =>
              services.some((service) => service.status === status),
            ).map((status) => ({
              value: status,
              label: healthLabels[status],
              icon: <Dot status={status} />,
              hint: count((service) => service.status, status),
            })),
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
          {
            key: "group",
            label: "Group",
            options: [...new Set(services.map((service) => service.group))].map(
              (group) => ({
                value: group,
                label: group,
                hint: count((service) => service.group, group),
              }),
            ),
            selected: groups,
            onChange: (value) => url.set({ group: value }),
          },
          {
            key: "visibility",
            label: "Visibility",
            single: true,
            options: [
              { value: "shown", label: "Shown", hint: shownCount },
              {
                value: "hidden",
                label: "Hidden",
                hint: services.length - shownCount,
              },
            ],
            selected: visibility,
            onChange: (value) => url.set({ visibility: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine
          label={services.length === 0 ? "No services" : "No matches"}
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Service
            </SortHeader>
            <SortHeader
              column="group"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Group
            </SortHeader>
            <SortHeader column="status" sort={sort} onSort={onSort}>
              Status
            </SortHeader>
            <SortHeader
              column="latency"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Latency
            </SortHeader>
            <SortHeader
              column="checked"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Checked
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((service) => {
              const problem = service.evidence.find(
                (item) => item.status !== "operational",
              );
              return (
                <li key={service.id} className={TABLE_ROW}>
                  <div className={cn(ROW, "py-1.5")}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Dot status={service.status} />
                      <span className="flex min-w-0 flex-col">
                        <span className="flex min-w-0 items-center gap-2">
                          <Link
                            href={serviceHref(service.id)}
                            className={ROW_LINK}
                          >
                            {service.name}
                          </Link>
                          {!service.visible ? (
                            <EyeOff
                              aria-label="Hidden"
                              className="size-3 shrink-0 text-muted-foreground"
                            />
                          ) : null}
                          <span className="hidden truncate font-mono text-[11px] text-muted-foreground lg:inline">
                            {service.id}
                          </span>
                        </span>
                        {problem ? (
                          <span className="truncate text-xs text-muted-foreground">
                            {problem.source}: {problem.detail ?? problem.status}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="hidden truncate text-xs text-muted-foreground md:block">
                      {service.group}
                    </span>
                    <span
                      className={cn("text-[13px]", healthText[service.status])}
                    >
                      {healthLabels[service.status]}
                    </span>
                    <span className="hidden text-right text-xs tabular-nums text-muted-foreground md:block">
                      {span(service.latencyMs)}
                    </span>
                    <span className="text-right text-xs text-muted-foreground">
                      <Ago value={service.checkedAt} />
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsolePage>
  );
}
