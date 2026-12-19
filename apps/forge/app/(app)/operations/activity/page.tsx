"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  Facts,
  LABEL_CLASS,
  LoadFailure,
} from "@repo/console/page";
import { useUrlState } from "@repo/console/use-url-state";
import {
  ACTIVITY_ACTOR_TYPES,
  ACTIVITY_SEVERITIES,
  type ActivityStatusClass,
  type SafeActivityEntry,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ChevronLeft, ChevronRight, Download, Loader2 } from "lucide-react";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { Ago, Dot, MetaList, TONE_TEXT } from "@/components/marks";
import {
  ACTIVITY_PAGE_SIZE,
  ACTIVITY_RANGES,
  ACTOR_TYPE_LABELS,
  activityKey,
  activityQueryFromKey,
  activityRange,
  facetDays,
  SEVERITY_TONE,
  STATUS_CLASS_LABELS,
  statusClassOf,
} from "@/lib/activity";
import { api, errorMessage } from "@/lib/api";
import { activityFacetsQuery, activityQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const STATUS_CLASSES: readonly ActivityStatusClass[] = [
  "success",
  "client_error",
  "server_error",
];
const STATUS_TONE: Record<
  ActivityStatusClass,
  "muted" | "warning" | "critical"
> = {
  success: "muted",
  client_error: "warning",
  server_error: "critical",
};

const ROW =
  "grid min-h-9 grid-cols-[4.5rem_minmax(0,1fr)_3rem] items-center gap-x-4 md:grid-cols-[5.5rem_5.5rem_minmax(0,1.3fr)_minmax(0,1fr)_3rem_4rem]";

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function RangeSwitch({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Time range"
      className="flex items-center rounded-md bg-surface/70 p-0.5 dark:bg-surface"
    >
      {ACTIVITY_RANGES.map((range) => {
        const active = range.value === value;
        return (
          <button
            key={range.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(range.value)}
            className={cn(
              "h-6 rounded px-2 font-mono text-[11px] tabular-nums transition-colors",
              active
                ? "bg-background text-accent-strong shadow-xs dark:bg-background/60"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            {range.label}
          </button>
        );
      })}
    </div>
  );
}

function FilterLink({
  children,
  onClick,
}: {
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded px-1 text-[11px] text-muted-foreground underline-offset-4 hover:text-accent-strong hover:underline"
    >
      {children}
    </button>
  );
}

function EntryDetail({
  entry,
  onFilter,
}: {
  entry: SafeActivityEntry;
  onFilter: (update: Record<string, string>) => void;
}) {
  const items: { label: string; value: React.ReactNode }[] = [
    {
      label: "Time",
      value: <span className="font-mono text-xs">{entry.ts}</span>,
    },
    {
      label: "Action",
      value: (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs">{entry.action}</span>
          <FilterLink onClick={() => onFilter({ action: entry.action })}>
            only this
          </FilterLink>
        </span>
      ),
    },
    {
      label: "Actor",
      value: (
        <span className="flex flex-wrap items-center gap-2">
          <span>{entry.actorLabel ?? ACTOR_TYPE_LABELS[entry.actorType]}</span>
          <span className="text-xs text-muted-foreground">
            {ACTOR_TYPE_LABELS[entry.actorType]}
          </span>
          {entry.actorId ? (
            <>
              <span className="font-mono text-[11px] text-muted-foreground">
                {entry.actorId}
              </span>
              <FilterLink
                onClick={() => onFilter({ actorId: entry.actorId ?? "" })}
              >
                only this
              </FilterLink>
            </>
          ) : null}
        </span>
      ),
    },
  ];
  if (entry.method || entry.path) {
    items.push({
      label: "Request",
      value: (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs break-all">
            {entry.method} {entry.path}
          </span>
          {entry.path ? (
            <FilterLink
              onClick={() =>
                onFilter({ pathPrefix: entry.path?.split("?")[0] ?? "" })
              }
            >
              this path
            </FilterLink>
          ) : null}
        </span>
      ),
    });
  }
  if (entry.statusCode !== null || entry.durationMs !== null) {
    items.push({
      label: "Response",
      value: (
        <span className="font-mono text-xs">
          {entry.statusCode ?? "—"}
          {entry.durationMs !== null ? ` · ${entry.durationMs} ms` : ""}
        </span>
      ),
    });
  }
  if (entry.ip) {
    items.push({
      label: "IP",
      value: (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs">{entry.ip}</span>
          <FilterLink onClick={() => onFilter({ ip: entry.ip ?? "" })}>
            only this
          </FilterLink>
        </span>
      ),
    });
  }
  if (entry.userAgent) {
    items.push({
      label: "User agent",
      value: (
        <span className="font-mono text-[11px] break-all">
          {entry.userAgent}
        </span>
      ),
    });
  }
  if (entry.targetType || entry.targetId) {
    items.push({
      label: "Target",
      value: (
        <span className="font-mono text-xs break-all">
          {entry.targetType} {entry.targetId}
        </span>
      ),
    });
  }
  if (entry.message) {
    items.push({ label: "Message", value: entry.message });
  }
  return (
    <div className="flex min-w-0 flex-col gap-3 border-l-2 border-border py-2 pr-2 pl-4">
      <Facts items={items} />
      {entry.metadata && Object.keys(entry.metadata).length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <span className={LABEL_CLASS}>Metadata</span>
          <pre className="max-h-72 overflow-auto rounded-md bg-surface/50 px-3 py-2 font-mono text-[11px] leading-relaxed text-accent-strong [scrollbar-width:thin]">
            {JSON.stringify(entry.metadata, null, 2)}
          </pre>
        </div>
      ) : null}
      <span className="font-mono text-[11px] text-muted-foreground">
        {entry.id}
      </span>
    </div>
  );
}

function ActivitySkeleton() {
  return (
    <ConsolePage className="gap-6">
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-[32rem] w-full" />
    </ConsolePage>
  );
}

function Activity() {
  const url = useUrlState();
  const page = Math.max(1, Number(url.get("page")) || 1);
  const key = activityKey(url, page);
  const range = activityRange(url.get("range"));
  const entries = useQuery(activityQuery, key, {
    intervalMs: page === 1 ? 15_000 : undefined,
  });
  const facets = useQuery(activityFacetsQuery, String(facetDays(range)), {
    intervalMs: 60_000,
  });
  const [open, setOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const filter = (update: Record<string, string | string[] | null>) =>
    url.set({ ...update, page: null });

  const exportNdjson = async () => {
    setExporting(true);
    try {
      const {
        page: _page,
        limit: _limit,
        ...filters
      } = activityQueryFromKey(key);
      await api.activity.exportNdjson(filters);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setExporting(false);
    }
  };

  const facetData = facets.data;
  const counts = (values: { value: string; count: number }[] | undefined) =>
    new Map((values ?? []).map((entry) => [entry.value, entry.count]));
  const categoryCounts = counts(facetData?.categories);
  const methodCounts = counts(facetData?.methods);
  const selectedCategories = url.getAll("category");
  const selectedMethods = url.getAll("method");
  const actorId = url.get("actorId");
  const action = url.get("action");

  const data = entries.data;
  const pagination = data?.pagination;
  const total = pagination?.total ?? 0;
  const first = total === 0 ? 0 : (page - 1) * ACTIVITY_PAGE_SIZE + 1;
  const last = Math.min(total, page * ACTIVITY_PAGE_SIZE);

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Activity"
        actions={
          <Button
            size="sm"
            variant="outline"
            disabled={exporting || total === 0}
            onClick={() => void exportNdjson()}
          >
            {exporting ? <Loader2 className="animate-spin" /> : <Download />}
            Export NDJSON
          </Button>
        }
        meta={
          <MetaList
            items={[
              data ? (
                <span key="total">
                  {total.toLocaleString("en-US")}{" "}
                  {total === 1 ? "entry" : "entries"} in {range}
                </span>
              ) : null,
              facetData?.oldestAt ? (
                <span key="oldest">
                  oldest kept <Ago value={facetData.oldestAt} suffix />
                </span>
              ) : null,
            ]}
          />
        }
      />
      <FilterBar
        primary
        query={url.get("q")}
        onQueryChange={(value) => filter({ q: value })}
        placeholder="Search actions, paths, messages"
        facets={[
          {
            key: "category",
            label: "Category",
            options: [
              ...new Set([
                ...(facetData?.categories.map((entry) => entry.value) ?? []),
                ...selectedCategories,
              ]),
            ].map((value) => ({
              value,
              label: value,
              hint: categoryCounts.get(value)?.toLocaleString("en-US"),
            })),
            selected: selectedCategories,
            onChange: (value) => filter({ category: value }),
          },
          {
            key: "severity",
            label: "Severity",
            options: ACTIVITY_SEVERITIES.map((severity) => ({
              value: severity,
              label: severity,
              icon: <Dot tone={SEVERITY_TONE[severity]} />,
            })),
            selected: url.getAll("severity"),
            onChange: (value) => filter({ severity: value }),
          },
          {
            key: "status",
            label: "Status",
            single: true,
            options: STATUS_CLASSES.map((status) => ({
              value: status,
              label: STATUS_CLASS_LABELS[status],
              icon: <Dot tone={STATUS_TONE[status]} />,
            })),
            selected: url.get("status") ? [url.get("status")] : [],
            onChange: (value) => filter({ status: value[0] ?? null }),
          },
          {
            key: "method",
            label: "Method",
            options: [
              ...new Set([
                ...(facetData?.methods.map((entry) => entry.value) ?? []),
                ...selectedMethods,
              ]),
            ].map((value) => ({
              value,
              label: value,
              hint: methodCounts.get(value)?.toLocaleString("en-US"),
            })),
            selected: selectedMethods,
            onChange: (value) => filter({ method: value }),
          },
          {
            key: "actorType",
            label: "Actor type",
            options: ACTIVITY_ACTOR_TYPES.map((type) => ({
              value: type,
              label: ACTOR_TYPE_LABELS[type],
            })),
            selected: url.getAll("actorType"),
            onChange: (value) => filter({ actorType: value }),
          },
          {
            key: "actorId",
            label: "Actor",
            single: true,
            options: [
              ...(facetData?.actors ?? []).map((actor) => ({
                value: actor.id,
                label: actor.label ?? actor.id,
                keywords: [actor.id],
                hint: actor.count.toLocaleString("en-US"),
              })),
              ...(actorId &&
              !(facetData?.actors ?? []).some((actor) => actor.id === actorId)
                ? [{ value: actorId, label: actorId }]
                : []),
            ],
            selected: actorId ? [actorId] : [],
            onChange: (value) => filter({ actorId: value[0] ?? null }),
          },
          {
            key: "action",
            label: "Action",
            single: true,
            options: [
              ...(facetData?.actions ?? []).map((entry) => ({
                value: entry.value,
                label: entry.value,
                hint: entry.count.toLocaleString("en-US"),
              })),
              ...(action &&
              !(facetData?.actions ?? []).some(
                (entry) => entry.value === action,
              )
                ? [{ value: action, label: action }]
                : []),
            ],
            selected: action ? [action] : [],
            onChange: (value) => filter({ action: value[0] ?? null }),
          },
        ]}
      >
        <RangeSwitch
          value={range}
          onChange={(value) => filter({ range: value })}
        />
      </FilterBar>
      {url.get("pathPrefix") || url.get("ip") ? (
        <div className="-mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {url.get("pathPrefix") ? (
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-surface/70 px-2 dark:bg-surface">
              path
              <span className="font-mono text-accent-strong">
                {url.get("pathPrefix")}*
              </span>
              <button
                type="button"
                aria-label="Clear path filter"
                onClick={() => filter({ pathPrefix: null })}
                className="hover:text-accent-strong"
              >
                ×
              </button>
            </span>
          ) : null}
          {url.get("ip") ? (
            <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-surface/70 px-2 dark:bg-surface">
              ip
              <span className="font-mono text-accent-strong">
                {url.get("ip")}
              </span>
              <button
                type="button"
                aria-label="Clear IP filter"
                onClick={() => filter({ ip: null })}
                className="hover:text-accent-strong"
              >
                ×
              </button>
            </span>
          ) : null}
        </div>
      ) : null}

      {!data ? (
        entries.loading ? (
          <Skeleton className="h-[32rem] w-full" />
        ) : (
          <LoadFailure
            error={entries.error}
            onRetry={() => void entries.reload()}
          />
        )
      ) : data.items.length === 0 ? (
        <EmptyLine label="No entries" />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <span className={LABEL_CLASS}>Time</span>
            <span className={cn(LABEL_CLASS, "hidden md:block")}>Category</span>
            <span className={LABEL_CLASS}>Action</span>
            <span className={cn(LABEL_CLASS, "hidden md:block")}>Actor</span>
            <span className={cn(LABEL_CLASS, "text-right")}>Status</span>
            <span className={cn(LABEL_CLASS, "hidden text-right md:block")}>
              Took
            </span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {data.items.map((entry) => {
              const expanded = open === entry.id;
              const status = statusClassOf(entry.statusCode);
              return (
                <li key={entry.id} className="flex flex-col">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : entry.id)}
                    className={cn(
                      ROW,
                      "-mx-2 px-2 py-1 text-left transition-colors hover:bg-surface/60",
                      expanded && "bg-surface/60",
                    )}
                  >
                    <span className="flex flex-col">
                      <span className="font-mono text-xs tabular-nums text-accent-strong">
                        {time(entry.ts)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {day(entry.ts)}
                      </span>
                    </span>
                    <span className="hidden min-w-0 items-center gap-2 md:flex">
                      <Dot tone={SEVERITY_TONE[entry.severity]} />
                      <span className="truncate text-xs text-muted-foreground">
                        {entry.category}
                      </span>
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span
                        className={cn(
                          "truncate font-mono text-xs",
                          entry.severity === "info"
                            ? "text-accent-strong"
                            : TONE_TEXT[SEVERITY_TONE[entry.severity]],
                        )}
                      >
                        {entry.action}
                      </span>
                      {entry.method || entry.path || entry.message ? (
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {entry.method || entry.path
                            ? `${entry.method ?? ""} ${entry.path ?? ""}`
                            : entry.message}
                        </span>
                      ) : null}
                    </span>
                    <span className="hidden min-w-0 flex-col md:flex">
                      <span className="truncate text-xs text-accent-strong">
                        {entry.actorLabel ?? ACTOR_TYPE_LABELS[entry.actorType]}
                      </span>
                      <span className="truncate text-[11px] text-muted-foreground">
                        {entry.ip ?? ACTOR_TYPE_LABELS[entry.actorType]}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "text-right font-mono text-xs tabular-nums",
                        status
                          ? TONE_TEXT[STATUS_TONE[status]]
                          : "text-muted-foreground",
                      )}
                    >
                      {entry.statusCode ?? "—"}
                    </span>
                    <span className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block">
                      {entry.durationMs === null
                        ? "—"
                        : `${entry.durationMs}ms`}
                    </span>
                  </button>
                  {expanded ? (
                    <EntryDetail entry={entry} onFilter={filter} />
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-end gap-2 pt-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {first.toLocaleString("en-US")}–{last.toLocaleString("en-US")} of{" "}
              {total.toLocaleString("en-US")}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Newer"
              disabled={page <= 1}
              onClick={() =>
                url.set({ page: page - 1 > 1 ? String(page - 1) : null })
              }
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Older"
              disabled={!pagination || page >= pagination.totalPages}
              onClick={() => url.set({ page: String(page + 1) })}
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
      )}
    </ConsolePage>
  );
}

export default function ActivityPage() {
  return (
    <Suspense fallback={<ActivitySkeleton />}>
      <Activity />
    </Suspense>
  );
}
