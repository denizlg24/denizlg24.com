"use client";

import type { ComboboxOption } from "@repo/console/combobox";
import { FilterBar } from "@repo/console/filter-bar";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  ROW_CONTROL,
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
import { TypedConfirm } from "@repo/console/typed-confirm";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import {
  Activity,
  EyeOff,
  HeartPulse,
  Loader2,
  RefreshCw,
  SquarePlus,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import type { ServiceRow, SourceRow } from "@/lib/admin-rows";
import type { SourceBinding } from "@/lib/config";
import { Ago } from "./ago";
import { ChoiceInput, serviceOptions } from "./form";
import { useAdminAction } from "./use-admin-action";

const SORT_KEYS = ["name", "kind", "mapping", "upstream", "checked"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "name", desc: false };
const IGNORE = "ignore";
const OWN = "own";
const ROW =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,11rem)_2rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.5fr)_minmax(0,14rem)_6rem_4rem_2rem]";

function mappingKind(binding: SourceBinding): "ignore" | "service" | "own" {
  return binding.kind;
}

function mappingValue(binding: SourceBinding): string {
  return binding.kind === "service" ? binding.serviceId : binding.kind;
}

function upstreamTone(status: string | null): string {
  if (!status) return "text-muted-foreground";
  if (status === "up") return "text-status-good";
  if (status === "down") return "text-status-critical";
  if (status === "paused" || status === "pending")
    return "text-muted-foreground";
  return "text-status-warning";
}

function SourceLine({
  source,
  services,
  groups,
  onForget,
}: {
  source: SourceRow;
  services: ServiceRow[];
  groups: string[];
  onForget: () => void;
}) {
  const { run, commit, pending } = useAdminAction();
  const Icon = source.kind === "monitor" ? Activity : HeartPulse;
  const binding = source.binding;
  const options: ComboboxOption[] = [
    {
      value: IGNORE,
      label: "Not shown",
      icon: <EyeOff />,
      group: "Mapping",
    },
    {
      value: OWN,
      label: "Own tile",
      icon: <SquarePlus />,
      group: "Mapping",
    },
    ...serviceOptions(services).map((option) => ({
      ...option,
      group: `Into · ${option.group ?? ""}`,
    })),
  ];
  const ownDefaults = (): Record<string, string> => ({
    kind: "own",
    name: binding.kind === "own" ? binding.name : source.name,
    group: binding.kind === "own" ? binding.group : "Other services",
    description:
      binding.kind === "own"
        ? binding.description
        : source.kind === "monitor"
          ? "External monitoring by Better Stack."
          : "Scheduled heartbeat monitored by Better Stack.",
  });

  return (
    <li className={cn(TABLE_ROW, "py-1.5")}>
      <div className={ROW}>
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon
            aria-label={source.kind}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13px] font-medium text-accent-strong">
                {source.name}
              </span>
              {source.missingSince ? (
                <span className="shrink-0 text-[11px] text-status-critical">
                  gone <Ago value={source.missingSince} suffix />
                </span>
              ) : null}
              {!source.explicit ? (
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  default
                </span>
              ) : null}
            </span>
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {source.url ?? source.id}
            </span>
          </span>
        </span>
        <span className={cn(ROW_CONTROL, "flex min-w-0 items-center gap-1.5")}>
          <ChoiceInput
            value={mappingValue(binding)}
            options={options}
            disabled={pending !== null}
            className="h-7 text-xs"
            onChange={(value) => {
              if (value === mappingValue(binding)) return;
              void run(
                "config-binding",
                source.id,
                value === IGNORE
                  ? { kind: "ignore" }
                  : value === OWN
                    ? ownDefaults()
                    : { kind: "service", serviceId: value },
              );
            }}
          />
          {pending ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
          ) : null}
        </span>
        <span
          className={cn(
            "hidden truncate text-xs md:block",
            upstreamTone(source.upstreamStatus),
          )}
        >
          {source.upstreamStatus ?? "—"}
          {source.monitorType ? (
            <span className="block truncate font-mono text-[11px] text-muted-foreground">
              {source.monitorType}
            </span>
          ) : null}
        </span>
        <span className="hidden text-right text-xs text-muted-foreground md:block">
          <Ago value={source.lastCheckedAt} />
        </span>
        <span className={cn(ROW_CONTROL, "flex justify-end")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Forget ${source.name}`}
            onClick={onForget}
          >
            <Trash2 />
          </Button>
        </span>
      </div>
      {binding.kind === "own" ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 pb-0.5 pl-6 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            Tile
            <span className={cn(ROW_CONTROL, "w-56 max-w-full")}>
              <InlineEdit
                label="tile name"
                value={binding.name}
                validate={(draft) =>
                  !draft.trim()
                    ? "Required"
                    : draft.length > 80
                      ? "At most 80 characters"
                      : null
                }
                onCommit={(name) =>
                  commit("config-binding", source.id, {
                    ...ownDefaults(),
                    name: name.trim(),
                  })
                }
              />
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            Group
            <span className={cn(ROW_CONTROL, "w-48")}>
              <ChoiceInput
                value={binding.group}
                className="h-7 text-xs"
                disabled={pending !== null}
                options={[...new Set([...groups, binding.group])].map(
                  (group) => ({ value: group, label: group }),
                )}
                onChange={(group) =>
                  void run("config-binding", source.id, {
                    ...ownDefaults(),
                    group,
                  })
                }
              />
            </span>
          </span>
          <span className="font-mono text-[11px]">{source.id}</span>
        </div>
      ) : null}
    </li>
  );
}

export function SourcesView({
  sources,
  services,
  groups,
}: {
  sources: SourceRow[];
  services: ServiceRow[];
  groups: string[];
}) {
  const url = useUrlState();
  const { run, pending } = useAdminAction();
  const [forgetting, setForgetting] = useState<SourceRow | null>(null);
  const query = url.get("q");
  const kinds = url.getAll("kind");
  const mappings = url.getAll("mapping");
  const upstream = url.getAll("upstream");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const serviceName = (id: string) =>
    services.find((service) => service.id === id)?.name ?? id;

  const filtered = sources.filter(
    (source) =>
      (kinds.length === 0 || kinds.includes(source.kind)) &&
      (mappings.length === 0 ||
        mappings.includes(mappingKind(source.binding))) &&
      (upstream.length === 0 ||
        upstream.includes(
          source.missingSince ? "gone" : (source.upstreamStatus ?? "none"),
        )) &&
      matchesQuery(query, [
        source.name,
        source.url,
        source.id,
        source.monitorType,
        source.binding.kind === "service"
          ? serviceName(source.binding.serviceId)
          : source.binding.kind === "own"
            ? source.binding.name
            : null,
      ]),
  );
  const sorted = sortRows(filtered, sort, (source, key) => {
    switch (key) {
      case "name":
        return source.name;
      case "kind":
        return source.kind;
      case "mapping":
        return source.binding.kind === "service"
          ? serviceName(source.binding.serviceId)
          : source.binding.kind === "own"
            ? `~${source.binding.name}`
            : "~~";
      case "upstream":
        return source.upstreamStatus;
      case "checked":
        return source.lastCheckedAt ? Date.parse(source.lastCheckedAt) : null;
    }
  });
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["checked"])) });
  const used = sources.filter(
    (source) => source.binding.kind !== "ignore",
  ).length;
  const upstreamValues = [
    ...new Set(
      sources.map((source) =>
        source.missingSince ? "gone" : (source.upstreamStatus ?? "none"),
      ),
    ),
  ].sort();

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Sources"
        meta={
          <>
            <span>Better Stack</span>
            <span>
              · {used} of {sources.length} in use
            </span>
          </>
        }
        actions={
          <Button
            size="sm"
            disabled={pending !== null}
            onClick={() => void run("sources-refresh", "")}
          >
            {pending === "sources-refresh" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <RefreshCw />
            )}
            Detect
          </Button>
        }
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search sources"
        shown={filtered.length}
        total={sources.length}
        facets={[
          {
            key: "kind",
            label: "Kind",
            options: (["monitor", "heartbeat"] as const).map((kind) => ({
              value: kind,
              label: kind === "monitor" ? "Monitor" : "Heartbeat",
              icon: kind === "monitor" ? <Activity /> : <HeartPulse />,
              hint: sources.filter((source) => source.kind === kind).length,
            })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
          {
            key: "mapping",
            label: "Mapping",
            options: (["service", "own", "ignore"] as const).map((kind) => ({
              value: kind,
              label:
                kind === "service"
                  ? "Into a service"
                  : kind === "own"
                    ? "Own tile"
                    : "Not shown",
              hint: sources.filter((source) => source.binding.kind === kind)
                .length,
            })),
            selected: mappings,
            onChange: (value) => url.set({ mapping: value }),
          },
          {
            key: "upstream",
            label: "Upstream",
            options: upstreamValues.map((value) => ({
              value,
              label: value,
              hint: sources.filter(
                (source) =>
                  (source.missingSince
                    ? "gone"
                    : (source.upstreamStatus ?? "none")) === value,
              ).length,
            })),
            selected: upstream,
            onChange: (value) => url.set({ upstream: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine label={sources.length === 0 ? "No sources" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Source
            </SortHeader>
            <SortHeader column="mapping" sort={sort} onSort={onSort}>
              Mapping
            </SortHeader>
            <SortHeader
              column="upstream"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Upstream
            </SortHeader>
            <SortHeader
              column="checked"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Checked
            </SortHeader>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((source) => (
              <SourceLine
                key={source.id}
                source={source}
                services={services}
                groups={groups}
                onForget={() => setForgetting(source)}
              />
            ))}
          </ul>
        </div>
      )}
      <TypedConfirm
        open={forgetting !== null}
        onOpenChange={(open) => {
          if (!open) setForgetting(null);
        }}
        title={`Forget ${forgetting?.name ?? "source"}`}
        keyword={forgetting?.externalId ?? ""}
        actionLabel="Forget"
        pending={pending === "config-source-forget"}
        onConfirm={async () => {
          if (!forgetting) return;
          const result = await run("config-source-forget", forgetting.id);
          if (result.ok) setForgetting(null);
        }}
      >
        <p className="text-muted-foreground">
          Mapping and tile overrides for{" "}
          <span className="font-mono text-accent-strong">{forgetting?.id}</span>{" "}
          are removed.
        </p>
      </TypedConfirm>
    </ConsolePage>
  );
}
