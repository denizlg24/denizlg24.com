"use client";

import type { Resource, ResourceType } from "@repo/schemas/platform";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import type { ReactNode } from "react";
import { type Facet, FilterBar } from "@/components/console/filter-bar";
import { StateDot } from "@/components/console/glyphs";
import { SortHeader } from "@/components/console/sort-header";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { shortAge } from "@/lib/console/format";
import { resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@/lib/console/sort";
import { childrenKey, childrenQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

export interface ChildColumn {
  key: string;
  label: string;
  /** Grid track: `minmax(0,1fr)`, `6rem`. */
  width: string;
  render: (resource: Resource, now: number) => ReactNode;
  sortValue: (resource: Resource) => string | number | null;
  align?: "start" | "end";
  /** Hidden below `md`. */
  wide?: boolean;
}

export interface ChildFacet {
  key: string;
  label: string;
  value: (resource: Resource) => string;
}

/** Children of one parent, of one type, as a searchable, sortable list. */
export function useChildren(
  parentId: string,
  group: string,
  type: ResourceType,
) {
  const children = useQuery(childrenQuery, childrenKey(group, type));
  return {
    ...children,
    items: (children.data ?? []).filter((child) =>
      child.id.startsWith(`${parentId}/`),
    ),
  };
}

const NAME = "name";
const MODIFIED = "modified";

export function ChildList({
  parentId,
  group,
  type,
  columns,
  facets = [],
  search,
  placeholder,
}: {
  parentId: string;
  group: string;
  type: ResourceType;
  columns: readonly ChildColumn[];
  facets?: readonly ChildFacet[];
  /** Extra search text per row beyond the name. */
  search?: (resource: Resource) => (string | null)[];
  placeholder: string;
}) {
  const url = useUrlState();
  const now = useNow();
  const children = useChildren(parentId, group, type);
  const keys = [NAME, ...columns.map((column) => column.key), MODIFIED];
  const fallback: SortState<string> = { key: NAME, desc: false };
  const sort = parseSort(url.get("sort"), keys, fallback);
  const query = url.get("q");
  const selected = new Map(
    facets.map((facet) => [facet.key, url.getAll(facet.key)]),
  );

  const all = children.items;
  const filtered = all.filter(
    (resource) =>
      facets.every((facet) => {
        const chosen = selected.get(facet.key) ?? [];
        return chosen.length === 0 || chosen.includes(facet.value(resource));
      }) && matchesQuery(query, [resource.name, ...(search?.(resource) ?? [])]),
  );
  const sorted = sortRows(filtered, sort, (resource, key) => {
    if (key === NAME) return resource.name;
    if (key === MODIFIED) return Date.parse(resource.systemData.lastModifiedAt);
    return (
      columns.find((column) => column.key === key)?.sortValue(resource) ?? null
    );
  });

  const template = [
    "minmax(0, 1.4fr)",
    ...columns.map((column) => column.width),
    "3.5rem",
  ].join(" ");
  const grid =
    "grid items-center gap-x-4 grid-cols-[minmax(0,1fr)_3.5rem] md:grid-cols-(--child-cols)";
  const style = { "--child-cols": template };
  const onSort = (column: string) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, [MODIFIED])),
    });

  const facetBar: Facet[] = facets.map((facet) => {
    const values = [...new Set(all.map(facet.value))].sort();
    return {
      key: facet.key,
      label: facet.label,
      options: values.map((value) => ({
        value,
        label: value,
        hint: all.filter((resource) => facet.value(resource) === value).length,
      })),
      selected: selected.get(facet.key) ?? [],
      onChange: (value) => url.set({ [facet.key]: value }),
    };
  });

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder={placeholder}
        facets={facetBar}
        shown={filtered.length}
        total={all.length}
      />
      {children.loading ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-7" />
          ))}
        </div>
      ) : children.error ? (
        <p role="alert" className="text-sm text-status-critical">
          {children.error}
        </p>
      ) : sorted.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {all.length === 0 ? "—" : "No matches"}
        </p>
      ) : (
        <div className="flex flex-col">
          <div className={cn(grid, "h-8 border-b")} style={style}>
            <SortHeader column={NAME} sort={sort} onSort={onSort}>
              Name
            </SortHeader>
            {columns.map((column) => (
              <SortHeader
                key={column.key}
                column={column.key}
                sort={sort}
                onSort={onSort}
                align={column.align}
                className="hidden md:inline-flex"
              >
                {column.label}
              </SortHeader>
            ))}
            <SortHeader
              column={MODIFIED}
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Modified
            </SortHeader>
          </div>
          <ul className="flex flex-col">
            {sorted.map((resource) => {
              const href = resourceHref(resource.id);
              return (
                <li
                  key={resource.id}
                  style={style}
                  className={cn(
                    grid,
                    "relative -mx-2 min-h-9 rounded-md px-2 text-[13px] transition-colors hover:bg-surface/60",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <StateDot state={resource.provisioningState} />
                    {href ? (
                      <Link
                        href={href}
                        className="min-w-0 truncate font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
                      >
                        {resource.name}
                      </Link>
                    ) : (
                      <span className="truncate">{resource.name}</span>
                    )}
                  </span>
                  {columns.map((column) => (
                    <span
                      key={column.key}
                      className={cn(
                        "hidden min-w-0 truncate text-foreground md:block",
                        column.align === "end" && "text-right",
                      )}
                    >
                      {column.render(resource, now)}
                    </span>
                  ))}
                  <time
                    dateTime={resource.systemData.lastModifiedAt}
                    className="text-right text-xs tabular-nums text-muted-foreground"
                  >
                    {shortAge(resource.systemData.lastModifiedAt, now)}
                  </time>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
