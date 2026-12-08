"use client";

import {
  PROVISIONING_STATES,
  RESOURCE_TYPES,
  type Resource,
  resourceTypeProvider,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { EmptyState } from "@repo/ui/empty-state";
import { Skeleton } from "@repo/ui/skeleton";
import Link from "next/link";
import { useState } from "react";
import { FilterBar } from "@/components/console/filter-bar";
import { CallerIcon, StateDot } from "@/components/console/glyphs";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { SortHeader } from "@/components/console/sort-header";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { frameworkOf, ResourceMark } from "@/components/marks";
import { shortAge } from "@/lib/console/format";
import { PROVIDER_LABEL, TYPE_LABEL } from "@/lib/console/kinds";
import { groupHref, resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@/lib/console/sort";
import { ALL, estateQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const PAGE_SIZE = 50;
const SORT_KEYS = ["name", "type", "group", "state", "modified", "by"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "modified", desc: true };

const ROW =
  "grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-x-4 md:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,1.2fr)_6rem_4rem_6rem]";

function tagPairs(resource: Resource): string[] {
  return Object.entries(resource.tags).map(([key, value]) => `${key}=${value}`);
}

function sortValue(resource: Resource, key: SortKey): string | number {
  switch (key) {
    case "name":
      return resource.name;
    case "type":
      return TYPE_LABEL[resource.type];
    case "group":
      return resource.group;
    case "state":
      return resource.provisioningState;
    case "modified":
      return Date.parse(resource.systemData.lastModifiedAt);
    case "by":
      return resource.systemData.lastModifiedBy;
  }
}

function ResourceRow({ resource, now }: { resource: Resource; now: number }) {
  const href = resourceHref(resource.id) ?? groupHref(resource.group);
  const busy = resource.provisioningState !== "Succeeded";
  return (
    <li className="relative -mx-2 px-2 transition-colors hover:bg-surface/60 has-[a:focus-visible]:bg-surface/70">
      <div className={`${ROW} min-h-9 py-1.5 md:py-0`}>
        <span className="flex min-w-0 items-center gap-2.5">
          <StateDot state={resource.provisioningState} />
          <span className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-2.5">
            <Link
              href={href}
              className="min-w-0 truncate text-[13px] font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
            >
              {resource.name}
            </Link>
            {resource.physicalName &&
            resource.physicalName !== resource.name ? (
              <span className="hidden min-w-0 truncate font-mono text-[11px] text-muted-foreground lg:inline">
                {resource.physicalName}
              </span>
            ) : null}
            <span className="min-w-0 truncate text-xs text-muted-foreground md:hidden">
              {TYPE_LABEL[resource.type]} · {resource.group}
            </span>
          </span>
        </span>
        <span className="hidden min-w-0 items-center gap-2 text-[13px] text-foreground md:flex">
          <ResourceMark
            type={resource.type}
            framework={frameworkOf(resource)}
            size="sm"
            className="text-muted-foreground"
          />
          <span className="truncate">{TYPE_LABEL[resource.type]}</span>
        </span>
        <span className="relative z-10 hidden min-w-0 md:block">
          <Link
            href={groupHref(resource.group)}
            className="truncate font-mono text-xs text-muted-foreground hover:text-accent-strong"
          >
            {resource.group}
          </Link>
        </span>
        <span
          className={`hidden text-[13px] md:block ${
            resource.provisioningState === "Failed"
              ? "text-status-critical"
              : busy
                ? "text-status-warning"
                : "text-muted-foreground"
          }`}
        >
          {resource.provisioningState}
        </span>
        <time
          dateTime={resource.systemData.lastModifiedAt}
          title={new Date(resource.systemData.lastModifiedAt).toLocaleString()}
          className="text-right text-xs tabular-nums text-muted-foreground"
        >
          {shortAge(resource.systemData.lastModifiedAt, now)}
        </time>
        <span className="hidden items-center gap-1.5 text-xs text-muted-foreground md:flex">
          <CallerIcon caller={resource.systemData.lastModifiedBy} />
          {resource.systemData.lastModifiedBy}
        </span>
      </div>
    </li>
  );
}

function TableSkeleton() {
  return (
    <div className="flex flex-col">
      <div className={`${ROW} h-8 border-b`}>
        <Skeleton className="h-2.5 w-12" />
      </div>
      {Array.from({ length: 16 }, (_, index) => (
        <div key={index} className={`${ROW} h-9 border-b border-border/60`}>
          <span className="flex items-center gap-2.5">
            <Skeleton className="size-1.5 rounded-full" />
            <Skeleton
              className="h-3.5"
              style={{ width: `${30 + ((index * 19) % 45)}%` }}
            />
          </span>
          <Skeleton className="hidden h-3 w-16 md:block" />
          <Skeleton className="hidden h-3 w-24 md:block" />
          <Skeleton className="hidden h-3 w-16 md:block" />
          <Skeleton className="ml-auto h-3 w-6" />
          <Skeleton className="hidden h-3 w-14 md:block" />
        </div>
      ))}
    </div>
  );
}

export function Resources() {
  const url = useUrlState();
  const now = useNow();
  const estate = useQuery(estateQuery, ALL, { intervalMs: 30_000 });
  const [limit, setLimit] = useState(PAGE_SIZE);

  const query = url.get("q");
  const types = url.getAll("type");
  const states = url.getAll("state");
  const groups = url.getAll("group");
  const tags = url.getAll("tag");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);

  if (!estate.data) {
    return (
      <ConsolePage className="gap-6">
        {estate.error ? (
          <LoadFailure
            error={estate.error}
            unreachable={estate.unreachable}
            onRetry={() => void estate.reload()}
          />
        ) : (
          <>
            <div className="h-9" />
            <TableSkeleton />
          </>
        )}
      </ConsolePage>
    );
  }

  const all = estate.data;
  const filtered = all.filter(
    (resource) =>
      (types.length === 0 || types.includes(resource.type)) &&
      (states.length === 0 || states.includes(resource.provisioningState)) &&
      (groups.length === 0 || groups.includes(resource.group)) &&
      (tags.length === 0 ||
        tags.every((tag) => tagPairs(resource).includes(tag))) &&
      matchesQuery(query, [
        resource.name,
        resource.physicalName,
        resource.group,
        TYPE_LABEL[resource.type],
        ...tagPairs(resource),
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const shown = sorted.slice(0, limit);

  const count = <T,>(pick: (resource: Resource) => T, value: T) =>
    all.filter((resource) => pick(resource) === value).length;

  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["modified"])),
    });

  const seenTags = [...new Set(all.flatMap(tagPairs))].sort();
  const seenGroups = [...new Set(all.map((resource) => resource.group))].sort();

  return (
    <ConsolePage className="gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          url.set({ q: value });
        }}
        placeholder="Search resources"
        shown={filtered.length}
        total={all.length}
        facets={[
          {
            key: "type",
            label: "Type",
            options: RESOURCE_TYPES.filter((type) =>
              all.some((resource) => resource.type === type),
            ).map((type) => ({
              value: type,
              label: TYPE_LABEL[type],
              keywords: [type],
              group: PROVIDER_LABEL[resourceTypeProvider(type)],
              icon: <ResourceMark type={type} size="sm" />,
              hint: count((resource) => resource.type, type),
            })),
            selected: types,
            onChange: (value) => url.set({ type: value }),
          },
          {
            key: "state",
            label: "State",
            options: PROVISIONING_STATES.filter((state) =>
              all.some((resource) => resource.provisioningState === state),
            ).map((state) => ({
              value: state,
              label: state,
              icon: <StateDot state={state} />,
              hint: count((resource) => resource.provisioningState, state),
            })),
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
          {
            key: "group",
            label: "Group",
            options: seenGroups.map((group) => ({
              value: group,
              label: group,
              hint: count((resource) => resource.group, group),
            })),
            selected: groups,
            onChange: (value) => url.set({ group: value }),
          },
          {
            key: "tag",
            label: "Tag",
            options: seenTags.map((tag) => ({
              value: tag,
              label: tag,
              hint: all.filter((resource) => tagPairs(resource).includes(tag))
                .length,
            })),
            selected: tags,
            onChange: (value) => url.set({ tag: value }),
          },
        ]}
      />

      {filtered.length === 0 ? (
        <EmptyState compact label="No resources" />
      ) : (
        <div className="flex flex-col">
          <div className={`${ROW} h-8 border-b`}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Name
            </SortHeader>
            <SortHeader
              column="type"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Type
            </SortHeader>
            <SortHeader
              column="group"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Group
            </SortHeader>
            <SortHeader
              column="state"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              State
            </SortHeader>
            <SortHeader
              column="modified"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Modified
            </SortHeader>
            <SortHeader
              column="by"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              By
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {shown.map((resource) => (
              <ResourceRow key={resource.id} resource={resource} now={now} />
            ))}
          </ul>
          {sorted.length > shown.length ? (
            <div className="flex items-center justify-center border-t pt-4">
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
