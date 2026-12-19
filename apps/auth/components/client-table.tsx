"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_LINK, TABLE_ROW } from "@repo/console/page";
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
import type {
  OAuthClientKind,
  OAuthClientSummary,
  OAuthResourceSummary,
} from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { timeOf } from "@/lib/format";
import { clientName, KIND_LABELS, resourceName } from "./client-parts";
import { Age, Dot, ShowMore, TableSkeleton } from "./parts";

const PAGE = 50;
const SORT_KEYS = ["name", "kind", "grants", "issued", "created"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "issued", desc: true };

const CLIENT_ROW =
  "grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.6fr)_6.5rem_minmax(0,1.4fr)_4rem_4.5rem_4.5rem]";

export function ClientTableSkeleton() {
  return (
    <TableSkeleton
      row={CLIENT_ROW}
      columns={[
        "ml-auto w-8 md:ml-0 md:w-16",
        "hidden md:block w-28",
        "hidden md:block w-6 justify-self-end",
        "hidden md:block w-8 justify-self-end",
        "hidden md:block w-8 justify-self-end",
      ]}
    />
  );
}

function sortValue(client: OAuthClientSummary, key: SortKey) {
  switch (key) {
    case "name":
      return clientName(client).toLowerCase();
    case "kind":
      return KIND_LABELS[client.kind];
    case "grants":
      return client.activeGrants;
    case "issued":
      return timeOf(client.lastIssuedAt);
    case "created":
      return timeOf(client.createdAt);
  }
}

/** Clients with search, kind/status/resource facets, sort and paging. */
export function ClientTable({
  clients,
  resources,
  hrefOf,
  resourceNoun,
  empty,
}: {
  clients: readonly OAuthClientSummary[];
  resources: readonly OAuthResourceSummary[];
  hrefOf: (client: OAuthClientSummary) => string;
  resourceNoun: string;
  empty: ReactNode;
}) {
  const url = useUrlState();
  const [limit, setLimit] = useState(PAGE);
  const query = url.get("q");
  const kinds = url.getAll("kind");
  const statuses = url.getAll("status");
  const used = url.getAll("resource");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);

  if (clients.length === 0) return empty;

  const filtered = clients.filter(
    (client) =>
      (kinds.length === 0 || kinds.includes(client.kind)) &&
      (statuses.length === 0 ||
        statuses.includes(client.disabled ? "disabled" : "active")) &&
      (used.length === 0 ||
        used.some((identifier) => client.resources.includes(identifier))) &&
      matchesQuery(query, [
        client.name,
        client.clientId,
        ...client.redirectUris,
        ...client.resources.map((id) => resourceName(id, resources)),
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const shown = sorted.slice(0, limit);
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(
        toggleSort(sort, column, ["grants", "issued", "created"]),
      ),
    });
  const presentKinds = (
    [
      "web",
      "native",
      "service",
      "dynamic",
    ] as const satisfies readonly OAuthClientKind[]
  ).filter((kind) => clients.some((client) => client.kind === kind));

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE);
          url.set({ q: value });
        }}
        placeholder="Search name, id, redirect"
        shown={filtered.length}
        total={clients.length}
        facets={[
          {
            key: "kind",
            label: "Kind",
            options: presentKinds.map((kind) => ({
              value: kind,
              label: KIND_LABELS[kind],
              hint: clients.filter((client) => client.kind === kind).length,
            })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
          {
            key: "status",
            label: "Status",
            options: [
              {
                value: "active",
                label: "Active",
                icon: <Dot tone="good" />,
                hint: clients.filter((client) => !client.disabled).length,
              },
              {
                value: "disabled",
                label: "Disabled",
                icon: <Dot tone="muted" />,
                hint: clients.filter((client) => client.disabled).length,
              },
            ],
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
          {
            key: "resource",
            label: `${resourceNoun[0]?.toUpperCase() ?? ""}${resourceNoun.slice(1)}`,
            options: resources.map((resource) => ({
              value: resource.identifier,
              label: resource.name,
              keywords: [resource.identifier],
              hint: clients.filter((client) =>
                client.resources.includes(resource.identifier),
              ).length,
            })),
            selected: used,
            onChange: (value) => url.set({ resource: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine label="No matching clients" />
      ) : (
        <div className="flex flex-col">
          <div className={cn(CLIENT_ROW, "h-8 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Name
            </SortHeader>
            <SortHeader
              column="kind"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Kind
            </SortHeader>
            <span className="hidden text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              {resourceNoun}s
            </span>
            <SortHeader
              column="grants"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Grants
            </SortHeader>
            <SortHeader column="issued" sort={sort} onSort={onSort} align="end">
              Issued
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
            {shown.map((client) => (
              <li key={client.clientId} className={TABLE_ROW}>
                <div className={cn(CLIENT_ROW, "min-h-9 py-1.5 md:py-0")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot
                      tone={client.disabled ? "muted" : "good"}
                      label={client.disabled ? "Disabled" : "Active"}
                    />
                    <span className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-2.5">
                      <Link
                        href={hrefOf(client)}
                        className={cn(
                          ROW_LINK,
                          client.disabled && "text-muted-foreground",
                        )}
                      >
                        {clientName(client)}
                      </Link>
                      <span className="hidden min-w-0 truncate font-mono text-[11px] text-muted-foreground lg:inline">
                        {client.clientId}
                      </span>
                      <span className="truncate text-xs text-muted-foreground md:hidden">
                        {KIND_LABELS[client.kind]} · {client.activeGrants}{" "}
                        grants
                      </span>
                    </span>
                  </span>
                  <span className="hidden truncate text-[13px] text-foreground md:block">
                    {KIND_LABELS[client.kind]}
                  </span>
                  <span className="hidden truncate text-xs text-muted-foreground md:block">
                    {client.resources.length > 0
                      ? client.resources
                          .map((id) => resourceName(id, resources))
                          .join(", ")
                      : "—"}
                  </span>
                  <span className="hidden text-right text-[13px] tabular-nums text-foreground md:block">
                    {client.activeGrants}
                  </span>
                  <Age
                    value={client.lastIssuedAt}
                    empty="never"
                    className="text-right text-xs text-muted-foreground"
                  />
                  <Age
                    value={client.createdAt}
                    className="hidden text-right text-xs text-muted-foreground md:block"
                  />
                </div>
              </li>
            ))}
          </ul>
          {sorted.length > shown.length ? (
            <ShowMore
              remaining={sorted.length - shown.length}
              step={PAGE}
              onMore={() => setLimit((current) => current + PAGE)}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
