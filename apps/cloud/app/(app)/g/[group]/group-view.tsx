"use client";

import { pluralize } from "@repo/cloud-ui/format";
import {
  formatGroupId,
  type Lock,
  PROVISIONING_STATES,
  type Resource,
  resourceTypeProvider,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui/dropdown-menu";
import { SectionLabel } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import {
  AlertTriangle,
  ChevronDown,
  Lock as LockIcon,
  Map as MapIcon,
  Plus,
} from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { FilterBar } from "@/components/console/filter-bar";
import { CallerIcon, KindIcon, StateDot } from "@/components/console/glyphs";
import { LaneMap } from "@/components/console/lane-map";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import {
  CREATABLE_TYPES,
  CREATE_LABEL,
  type CreatableType,
} from "@/lib/console/create-model";
import { shortAge } from "@/lib/console/format";
import { buildGroupModel, type GroupRow } from "@/lib/console/group-model";
import {
  KIND_LABEL,
  type Kind,
  kindOf,
  PROVIDER_LABEL,
  TYPE_LABEL,
} from "@/lib/console/kinds";
import { layoutLanes, neighbourhood } from "@/lib/console/lanes";
import { resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import {
  groupContentsQuery,
  groupLocksQuery,
  groupQuery,
  groupReferencesQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const ROW =
  "grid min-h-9 grid-cols-[0.375rem_minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[0.375rem_minmax(0,1fr)_minmax(0,auto)_5rem]";

function Mono({ children }: { children: ReactNode }) {
  return <span className="truncate font-mono text-[11px]">{children}</span>;
}

function serverLabel(server: string): string {
  return server === "shared"
    ? "shared"
    : server.replace(/^dedicated:/, "dedicated ");
}

/** The type-specific middle of a row. */
function Summary({ row }: { row: GroupRow }) {
  const { resource } = row;
  switch (resource.type) {
    case "Deniz.Web/sites": {
      const props = resource.properties;
      return (
        <>
          <span>{props.framework ?? props.runtime ?? props.builder}</span>
          <Mono>{props.repository.productionBranch}</Mono>
          {props.pausedAt ? (
            <span className="text-status-warning">paused</span>
          ) : null}
        </>
      );
    }
    case "Deniz.Data/postgresDatabases":
    case "Deniz.Data/mongoDatabases":
      return (
        <>
          <span>{TYPE_LABEL[resource.type]}</span>
          <span>{serverLabel(resource.properties.server)}</span>
          <Mono>{resource.properties.database}</Mono>
        </>
      );
    case "Deniz.Data/redisCaches":
      return (
        <>
          <span>redis</span>
          <span>{serverLabel(resource.properties.server)}</span>
          {resource.properties.keyPrefix ? (
            <Mono>{resource.properties.keyPrefix}</Mono>
          ) : null}
        </>
      );
    case "Deniz.Storage/buckets":
      return <Mono>{resource.properties.bucket}</Mono>;
    case "Deniz.Search/meiliIndexes":
      return <Mono>{resource.properties.indexPrefix}</Mono>;
    case "Deniz.KeyVault/vaults":
      return (
        <>
          <span className="tabular-nums">
            {row.secretCount} {row.secretCount === 1 ? "secret" : "secrets"}
          </span>
          {row.expiringCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-status-warning">
              <AlertTriangle aria-hidden className="size-3" />
              <span className="tabular-nums">{row.expiringCount}</span>
              <span className="sr-only">expiring</span>
            </span>
          ) : null}
        </>
      );
    case "Deniz.Identity/managedIdentities":
    case "Deniz.Identity/servicePrincipals":
      return <Mono>{resource.properties.clientId ?? "—"}</Mono>;
    case "Deniz.Network/dnsRecords":
      return (
        <>
          <span>{resource.properties.recordType}</span>
          <Mono>{resource.properties.content}</Mono>
        </>
      );
    case "Deniz.External/endpoints":
      return <span>{resource.properties.consumer}</span>;
    default:
      return <span>{TYPE_LABEL[resource.type]}</span>;
  }
}

const CONSUMER_KINDS: readonly Kind[] = ["sites", "external"];

function Relation({ row, kind }: { row: GroupRow; kind: Kind }) {
  const consumer = CONSUMER_KINDS.includes(kind);
  const count = consumer ? row.uses : row.usedBy;
  return (
    <span className="hidden text-right text-xs tabular-nums text-muted-foreground sm:block">
      {count === 0 ? "—" : consumer ? `uses ${count}` : `used by ${count}`}
    </span>
  );
}

function ResourceListRow({
  row,
  kind,
  locked,
  state,
  onHover,
}: {
  row: GroupRow;
  kind: Kind;
  locked: boolean;
  state: "active" | "related" | "dim" | null;
  onHover: (id: string | null) => void;
}) {
  const { resource } = row;
  const href = resourceHref(resource.id);
  return (
    <li>
      <Link
        href={href ?? "#"}
        onMouseEnter={() => onHover(resource.id)}
        onFocus={() => onHover(resource.id)}
        onBlur={() => onHover(null)}
        className={cn(
          ROW,
          "-mx-2 rounded-md px-2 transition-[background-color,opacity] duration-150 hover:bg-surface/70 focus-visible:bg-surface/70 focus-visible:outline-none",
          state === "active" && "bg-surface",
          state === "related" && "bg-surface/50",
          state === "dim" && "opacity-50",
        )}
      >
        <StateDot state={resource.provisioningState} />
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-accent-strong">
            {resource.name}
          </span>
          {resource.provisioningState !== "Succeeded" ? (
            <span
              className={cn(
                "shrink-0 text-xs",
                resource.provisioningState === "Failed"
                  ? "text-status-critical"
                  : "text-status-warning",
              )}
            >
              {resource.provisioningState}
            </span>
          ) : null}
          {locked ? (
            <LockIcon
              aria-label="Locked"
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : null}
        </span>
        <span className="col-span-2 col-start-2 -mt-1.5 flex min-w-0 items-center gap-2.5 pb-1.5 text-xs text-muted-foreground sm:col-span-1 sm:col-start-auto sm:mt-0 sm:justify-end sm:pb-0">
          <Summary row={row} />
        </span>
        <Relation row={row} kind={kind} />
      </Link>
      {row.children.length > 0 ? (
        <ul className="ml-[0.1875rem] border-l pl-4">
          {row.children.map((child) => (
            <li key={child.id}>
              <Link
                href={resourceHref(child.id) ?? "#"}
                className="-mx-2 flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-foreground hover:bg-surface/70"
              >
                <StateDot state={child.provisioningState} />
                <span className="truncate">{child.name}</span>
                <span className="text-xs text-muted-foreground">slot</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function GroupSkeleton() {
  return (
    <ConsolePage className="gap-8">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-3 w-80" />
      </div>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,58fr)_minmax(0,42fr)]">
        <div className="flex flex-col gap-6">
          {[4, 3, 1].map((rows, section) => (
            <div key={section} className="flex flex-col gap-2">
              <Skeleton className="h-2.5 w-16" />
              {Array.from({ length: rows }, (_, index) => (
                <div key={index} className={ROW}>
                  <Skeleton className="size-1.5 rounded-full" />
                  <Skeleton
                    className="h-3.5"
                    style={{ width: `${35 + ((index * 21) % 35)}%` }}
                  />
                  <Skeleton className="h-3 w-28" />
                  <Skeleton className="ml-auto h-3 w-12" />
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="hidden grid-cols-3 gap-10 lg:grid">
          {[5, 4, 2].map((rows, lane) => (
            <div key={lane} className="flex flex-col gap-3">
              <Skeleton className="h-2.5 w-14" />
              {Array.from({ length: rows }, (_, index) => (
                <Skeleton key={index} className="h-4 w-4/5" />
              ))}
            </div>
          ))}
        </div>
      </div>
    </ConsolePage>
  );
}

function NotFound({ group }: { group: string }) {
  return (
    <ConsolePage>
      <div className="flex flex-col gap-2">
        <h1 className="font-calistoga text-3xl text-accent-strong">{group}</h1>
        <p className="font-mono text-xs text-muted-foreground">
          {formatGroupId(group)} · Not found
        </p>
      </div>
    </ConsolePage>
  );
}

function NewMenu({ group }: { group: string }) {
  const byProvider = new Map<string, CreatableType[]>();
  for (const type of CREATABLE_TYPES) {
    const provider = PROVIDER_LABEL[resourceTypeProvider(type)];
    byProvider.set(provider, [...(byProvider.get(provider) ?? []), type]);
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className="gap-1">
          <Plus />
          New
          <ChevronDown className="size-3 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {[...byProvider].map(([provider, types], index) => (
          <DropdownMenuGroup key={provider}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
              {provider}
            </DropdownMenuLabel>
            {types.map((type) => (
              <DropdownMenuItem key={type} asChild>
                <Link
                  href={`/new?type=${encodeURIComponent(type)}&group=${encodeURIComponent(group)}`}
                >
                  <KindIcon kind={kindOf(type)} />
                  {CREATE_LABEL[type]}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LockBadge({ locks }: { locks: Lock[] }) {
  if (locks.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-3">
      {locks.map((lock) => (
        <span
          key={lock.id}
          title={lock.notes ?? undefined}
          className="inline-flex items-center gap-1.5 text-xs text-accent-strong"
        >
          <LockIcon aria-hidden className="size-3 text-muted-foreground" />
          {lock.level}
        </span>
      ))}
    </span>
  );
}

export function GroupView({ group }: { group: string }) {
  const url = useUrlState();
  const now = useNow();
  const [hovered, setHovered] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const detail = useQuery(groupQuery, group);
  const contents = useQuery(groupContentsQuery, group, { intervalMs: 30_000 });
  const references = useQuery(groupReferencesQuery, group, {
    intervalMs: 60_000,
  });
  const locks = useQuery(groupLocksQuery, group);

  const query = url.get("q");
  const kinds = url.getAll("kind");
  const states = url.getAll("state");

  if (detail.status === 404) return <NotFound group={group} />;
  if (!(detail.data && contents.data && references.data)) {
    const failed = detail.error ?? contents.error ?? references.error;
    if (failed) {
      return (
        <ConsolePage>
          <LoadFailure
            error={failed}
            unreachable={detail.unreachable || contents.unreachable}
            onRetry={() => {
              void detail.reload();
              void contents.reload();
              void references.reload();
            }}
          />
        </ConsolePage>
      );
    }
    return <GroupSkeleton />;
  }

  const groupData = detail.data.data;
  const { resources, slots, secrets } = contents.data;
  const model = buildGroupModel({
    group,
    resources,
    slots,
    secrets,
    references: references.data,
    now,
  });
  const layout = layoutLanes(model.nodes, model.edges);
  const focus = hovered ? neighbourhood(layout.edges, hovered) : null;

  const groupLocks = (locks.data ?? []).filter(
    (lock) => lock.scope === groupData.id,
  );
  const lockedIds = new Set((locks.data ?? []).map((lock) => lock.scope));

  const latest = resources.reduce<Resource | null>(
    (best, resource) =>
      !best ||
      resource.systemData.lastModifiedAt > best.systemData.lastModifiedAt
        ? resource
        : best,
    null,
  );
  const siteCount = resources.filter(
    (resource) => resource.type === "Deniz.Web/sites",
  ).length;

  const matches = (resource: Resource) =>
    (kinds.length === 0 || kinds.includes(kindOf(resource.type))) &&
    (states.length === 0 || states.includes(resource.provisioningState)) &&
    matchesQuery(query, [
      resource.name,
      resource.physicalName,
      TYPE_LABEL[resource.type],
      ...Object.values(resource.tags),
    ]);
  const sections = model.sections
    .map((section) => ({
      ...section,
      rows: section.rows.filter((row) => matches(row.resource)),
    }))
    .filter((section) => section.rows.length > 0);
  const shown = sections.reduce((sum, section) => sum + section.rows.length, 0);
  const hasMap = layout.edges.length > 0;

  const rowState = (id: string) => {
    if (!focus) return null;
    if (id === hovered) return "active";
    return focus.nodes.has(id) ? "related" : "dim";
  };

  const map = (
    <LaneMap
      layout={layout}
      meta={model.meta}
      hovered={hovered}
      onHover={setHovered}
    />
  );

  return (
    <ConsolePage className="gap-8">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h1 className="min-w-0 font-calistoga text-3xl leading-tight text-accent-strong break-words">
            {groupData.name}
          </h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <LockBadge locks={groupLocks} />
            <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              {Object.entries(groupData.tags).map(([key, value], index) => (
                <span key={key} title={key}>
                  {index > 0 ? (
                    <span className="mr-1.5 text-border">·</span>
                  ) : null}
                  {value}
                </span>
              ))}
            </span>
            <NewMenu group={groupData.name} />
          </div>
        </div>
        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {pluralize(resources.length, "resource")}
          </span>
          <span className="text-border">·</span>
          <span className="tabular-nums">{pluralize(siteCount, "site")}</span>
          {latest ? (
            <>
              <span className="text-border">·</span>
              <span className="inline-flex items-center gap-1">
                last change {shortAge(latest.systemData.lastModifiedAt, now)} by
                <CallerIcon
                  caller={latest.systemData.lastModifiedBy}
                  className="size-3"
                />
                {latest.systemData.lastModifiedBy}
              </span>
            </>
          ) : null}
        </p>
      </header>

      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder={`Search ${groupData.name}`}
        shown={shown}
        total={resources.length}
        facets={[
          {
            key: "kind",
            label: "Kind",
            options: model.sections.map((section) => ({
              value: section.kind,
              label: KIND_LABEL[section.kind],
              icon: <KindIcon kind={section.kind} />,
              hint: section.rows.length,
            })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
          {
            key: "state",
            label: "State",
            options: PROVISIONING_STATES.filter((state) =>
              resources.some(
                (resource) => resource.provisioningState === state,
              ),
            ).map((state) => ({
              value: state,
              label: state,
              icon: <StateDot state={state} />,
            })),
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
        ]}
      />

      <div
        className={cn(
          "grid gap-x-12 gap-y-8",
          hasMap && "lg:grid-cols-[minmax(0,58fr)_minmax(0,42fr)]",
        )}
      >
        <div className="flex min-w-0 flex-col gap-7">
          {sections.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {resources.length === 0 ? "—" : "No matches"}
            </p>
          ) : (
            sections.map((section) => (
              <section key={section.kind} className="flex flex-col gap-1">
                <SectionLabel count={section.rows.length}>
                  {KIND_LABEL[section.kind]}
                </SectionLabel>
                <ul className="flex flex-col">
                  {section.rows.map((row) => (
                    <ResourceListRow
                      key={row.resource.id}
                      row={row}
                      kind={section.kind}
                      locked={lockedIds.has(row.resource.id)}
                      state={rowState(row.resource.id)}
                      onHover={setHovered}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>

        {hasMap ? (
          <aside aria-label="Dependency map" className="min-w-0">
            <div className="hidden lg:sticky lg:top-28 lg:block">{map}</div>
            <div className="flex flex-col gap-3 lg:hidden">
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={mapOpen}
                onClick={() => setMapOpen((open) => !open)}
                className="-mx-2 w-fit gap-1.5 text-muted-foreground"
              >
                <MapIcon />
                Map
                <ChevronDown
                  className={cn(
                    "size-3 transition-transform",
                    mapOpen && "rotate-180",
                  )}
                />
              </Button>
              {mapOpen ? map : null}
            </div>
          </aside>
        ) : null}
      </div>
    </ConsolePage>
  );
}
