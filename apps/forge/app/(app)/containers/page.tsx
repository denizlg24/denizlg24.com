"use client";

import { formatBytes, formatPercent } from "@repo/cloud-ui/format";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  MetaDot,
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
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { Suspense } from "react";
import { Ago, CONDITION_TONE, Dot, Meter, TONE_TEXT } from "@/components/marks";
import {
  CONDITION_LABELS,
  CONTAINER_ROLES,
  type ContainerCondition,
  containerCondition,
  type HostContainer,
  mergeContainers,
  ROLE_LABELS,
} from "@/lib/containers";
import {
  ALL,
  agentQuery,
  LIVE_MS,
  platformContainersQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

const SORTS = ["name", "state", "cpu", "memory", "created"] as const;
type Sort = (typeof SORTS)[number];
const DEFAULT_SORT: SortState<Sort> = { key: "state", desc: false };
const CONDITIONS: readonly ContainerCondition[] = [
  "unhealthy",
  "starting",
  "down",
  "running",
];
const CONDITION_RANK: Record<ContainerCondition, number> = {
  unhealthy: 0,
  starting: 1,
  down: 2,
  running: 3,
};

const ROW =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_5.5rem_4.5rem] items-center gap-x-5 md:grid-cols-[minmax(0,1.6fr)_7rem_6rem_minmax(0,0.8fr)_6rem_4.5rem]";

function sortValue(
  container: HostContainer,
  key: Sort,
): string | number | null {
  switch (key) {
    case "name":
      return container.name;
    case "state":
      return `${CONDITION_RANK[containerCondition(container)]}${container.name}`;
    case "cpu":
      return container.cpuPercent;
    case "memory":
      return container.memoryBytes;
    case "created":
      return container.createdAt ? Date.parse(container.createdAt) : null;
  }
}

function ContainersSkeleton() {
  return (
    <ConsolePage className="gap-6">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-80 w-full" />
    </ConsolePage>
  );
}

function Containers() {
  const url = useUrlState();
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const platform = useQuery(platformContainersQuery, ALL, {
    intervalMs: LIVE_MS,
  });
  const ready = agent.data !== undefined || platform.data !== undefined;
  if (!ready) {
    if (agent.loading || platform.loading) return <ContainersSkeleton />;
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

  const containers = mergeContainers(
    agent.data?.agent?.containers ?? null,
    platform.data ?? null,
  );
  const query = url.get("q");
  const roles = url.getAll("role");
  const states = url.getAll("state");
  const projects = url.getAll("project");
  const slots = url.getAll("slot");
  const sort = parseSort(url.get("sort"), SORTS, DEFAULT_SORT);
  const filtered = containers.filter(
    (container) =>
      (roles.length === 0 || roles.includes(container.role)) &&
      (states.length === 0 || states.includes(containerCondition(container))) &&
      (projects.length === 0 ||
        (container.project !== null && projects.includes(container.project))) &&
      (slots.length === 0 ||
        (container.slot !== null && slots.includes(container.slot))) &&
      matchesQuery(query, [
        container.name,
        container.shortId,
        container.image,
        container.project,
        container.status,
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const onSort = (column: Sort) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["cpu", "memory", "created"])),
    });
  const count = (predicate: (container: HostContainer) => boolean) =>
    containers.filter(predicate).length;
  const running = count(
    (container) => containerCondition(container) === "running",
  );
  const memory = containers.reduce(
    (sum, container) => sum + (container.memoryBytes ?? 0),
    0,
  );
  const projectNames = [
    ...new Set(
      containers
        .map((container) => container.project)
        .filter((project): project is string => project !== null),
    ),
  ].sort();
  const slotNames = [
    ...new Set(
      containers
        .map((container) => container.slot)
        .filter((slot): slot is string => slot !== null),
    ),
  ].sort();

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Containers"
        meta={
          <>
            <span>
              {running}/{containers.length} running
            </span>
            <MetaDot />
            <span>{formatBytes(memory)} resident</span>
            {platform.error && !platform.data ? (
              <>
                <MetaDot />
                <span className="text-status-warning">
                  platform containers unavailable
                </span>
              </>
            ) : null}
          </>
        }
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search names, images, ids"
        shown={filtered.length}
        total={containers.length}
        facets={[
          {
            key: "state",
            label: "State",
            options: CONDITIONS.filter((condition) =>
              containers.some(
                (container) => containerCondition(container) === condition,
              ),
            ).map((condition) => ({
              value: condition,
              label: CONDITION_LABELS[condition],
              icon: <Dot tone={CONDITION_TONE[condition]} />,
              hint: count(
                (container) => containerCondition(container) === condition,
              ),
            })),
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
          {
            key: "role",
            label: "Role",
            options: CONTAINER_ROLES.filter((role) =>
              containers.some((container) => container.role === role),
            ).map((role) => ({
              value: role,
              label: ROLE_LABELS[role],
              hint: count((container) => container.role === role),
            })),
            selected: roles,
            onChange: (value) => url.set({ role: value }),
          },
          ...(projectNames.length > 0
            ? [
                {
                  key: "project",
                  label: "Project",
                  options: projectNames.map((project) => ({
                    value: project,
                    label: project,
                    hint: count((container) => container.project === project),
                  })),
                  selected: projects,
                  onChange: (value: string[]) => url.set({ project: value }),
                },
              ]
            : []),
          ...(slotNames.length > 1
            ? [
                {
                  key: "slot",
                  label: "Slot",
                  options: slotNames.map((slot) => ({
                    value: slot,
                    label: slot,
                    hint: count((container) => container.slot === slot),
                  })),
                  selected: slots,
                  onChange: (value: string[]) => url.set({ slot: value }),
                },
              ]
            : []),
        ]}
      />
      {sorted.length === 0 ? (
        <EmptyLine
          label={containers.length === 0 ? "No containers" : "No matches"}
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Container
            </SortHeader>
            <span className="hidden text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              Role
            </span>
            <SortHeader column="state" sort={sort} onSort={onSort}>
              State
            </SortHeader>
            <SortHeader
              column="cpu"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              CPU
            </SortHeader>
            <SortHeader
              column="memory"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Memory
            </SortHeader>
            <SortHeader
              column="created"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Age
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((container) => {
              const condition = containerCondition(container);
              return (
                <li key={container.id} className={TABLE_ROW}>
                  <div className={cn(ROW, "py-1.5")}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Dot
                        tone={CONDITION_TONE[condition]}
                        pulse={condition === "unhealthy"}
                      />
                      <span className="flex min-w-0 flex-col">
                        <Link
                          href={`/containers/${encodeURIComponent(container.id)}`}
                          className={ROW_LINK}
                        >
                          {container.name}
                        </Link>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {container.image}
                        </span>
                      </span>
                    </span>
                    <span className="hidden min-w-0 flex-col md:flex">
                      <span className="truncate text-xs text-accent-strong">
                        {container.project ?? ROLE_LABELS[container.role]}
                      </span>
                      {container.slot ? (
                        <span className="text-[11px] text-muted-foreground">
                          {container.slot}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "text-[13px]",
                        TONE_TEXT[CONDITION_TONE[condition]],
                      )}
                    >
                      {CONDITION_LABELS[condition]}
                    </span>
                    <span className="hidden items-center gap-2.5 md:flex">
                      <Meter
                        percent={container.cpuPercent}
                        tone="good"
                        label={`${container.name} CPU`}
                      />
                      <span className="w-12 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
                        {formatPercent(container.cpuPercent)}
                      </span>
                    </span>
                    <span className="hidden text-right font-mono text-xs tabular-nums text-accent-strong md:block">
                      {container.memoryBytes === null
                        ? "—"
                        : formatBytes(container.memoryBytes)}
                    </span>
                    <span className="text-right text-xs text-muted-foreground">
                      <Ago value={container.createdAt} />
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

export default function ContainersPage() {
  return (
    <Suspense fallback={<ContainersSkeleton />}>
      <Containers />
    </Suspense>
  );
}
