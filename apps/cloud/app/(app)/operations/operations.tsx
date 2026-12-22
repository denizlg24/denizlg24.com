"use client";

import {
  OPERATION_STATUSES,
  type Operation,
  PLATFORM_CALLERS,
  parseResourceId,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { EmptyState } from "@repo/ui/empty-state";
import { SectionLabel } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CopyInline, ErrorBlock } from "@/components/console/code-block";
import { FilterBar } from "@/components/console/filter-bar";
import {
  CallerIcon,
  KindIcon,
  OperationDot,
} from "@/components/console/glyphs";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { SortHeader } from "@/components/console/sort-header";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { operationDuration, splitOperations } from "@/lib/console/feeds";
import {
  describeAction,
  operationVerb,
  shortAge,
  shortDuration,
} from "@/lib/console/format";
import { kindOf, TYPE_LABEL } from "@/lib/console/kinds";
import { groupHref, resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@/lib/console/sort";
import { ALL, FEED_CAP, operationsFeedQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const PAGE_SIZE = 50;
const SORT_KEYS = ["target", "group", "started", "duration"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "started", desc: true };

const ROW =
  "grid grid-cols-[0.375rem_minmax(0,1fr)_3rem_1rem] items-center gap-x-3 md:grid-cols-[0.375rem_minmax(0,1fr)_minmax(0,9rem)_6rem_4rem_3.5rem_1rem] md:gap-x-4";

function targetOf(operation: Operation) {
  const parsed = parseResourceId(operation.target);
  return {
    parsed,
    name: parsed?.names.join("/") ?? operation.target,
    href: resourceHref(operation.target),
  };
}

function operationText(operation: Operation): string[] {
  const { name, parsed } = targetOf(operation);
  return [
    name,
    operationVerb(operation.action),
    operation.status,
    operation.caller,
    operation.group ?? "",
    parsed ? TYPE_LABEL[parsed.type] : "",
    operation.error?.code ?? "",
    operation.error?.message ?? "",
  ];
}

function OperationRow({
  operation,
  now,
  expanded,
  onToggle,
}: {
  operation: Operation;
  now: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { parsed, name, href } = targetOf(operation);
  const failed = operation.status === "Failed";
  const open =
    operation.status === "Running" || operation.status === "Accepted";
  const detailId = `operation-${operation.id}`;
  return (
    <li className="-mx-2 px-2 transition-colors hover:bg-surface/50">
      <div className={cn(ROW, "min-h-9 py-1.5 md:py-0")}>
        <OperationDot status={operation.status} />
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-[13px]">
          <span
            className={cn(
              "shrink-0",
              failed
                ? "text-status-critical"
                : open
                  ? "text-status-warning"
                  : "text-muted-foreground",
            )}
          >
            {operationVerb(operation.action)}
          </span>
          {href ? (
            <Link
              href={href}
              className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium text-accent-strong hover:underline"
            >
              {parsed ? (
                <KindIcon
                  kind={kindOf(parsed.type)}
                  className="text-muted-foreground"
                />
              ) : null}
              <span className="truncate">{name}</span>
            </Link>
          ) : (
            <span className="truncate text-accent-strong">{name}</span>
          )}
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {parsed
              ? TYPE_LABEL[parsed.type]
              : describeAction(operation.action).verb}
          </span>
          <span className="basis-full font-mono text-[11px] text-muted-foreground md:hidden">
            {operation.group ?? "—"} · {operation.caller}
          </span>
        </span>
        <span className="hidden min-w-0 md:block">
          {operation.group ? (
            <Link
              href={groupHref(operation.group)}
              className="truncate font-mono text-xs text-muted-foreground hover:text-accent-strong"
            >
              {operation.group}
            </Link>
          ) : null}
        </span>
        <span className="hidden items-center gap-1.5 text-xs text-muted-foreground md:flex">
          <CallerIcon caller={operation.caller} />
          {operation.caller}
        </span>
        <span
          className={cn(
            "hidden text-right text-xs tabular-nums md:block",
            open ? "text-status-warning" : "text-muted-foreground",
          )}
        >
          {shortDuration(operationDuration(operation, now))}
        </span>
        <time
          dateTime={operation.startedAt}
          title={new Date(operation.startedAt).toLocaleString()}
          className="text-right text-xs tabular-nums text-muted-foreground"
        >
          {shortAge(operation.startedAt, now)}
        </time>
        {operation.error ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailId}
            aria-label={expanded ? "Hide error" : "Show error"}
            onClick={onToggle}
            className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-surface hover:text-accent-strong"
          >
            <ChevronRight
              className={cn(
                "size-3.5 transition-transform",
                expanded && "rotate-90",
              )}
            />
          </button>
        ) : (
          <span />
        )}
      </div>
      {expanded && operation.error ? (
        <div
          id={detailId}
          className="mb-3 ml-[calc(0.375rem+0.75rem)] flex flex-col gap-1.5 pt-1"
        >
          <ErrorBlock error={operation.error} />
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-mono text-[11px] text-muted-foreground">
            <CopyInline value={operation.id} label="Copy operation id" />
            {operation.endedAt ? (
              <span>
                · ended {new Date(operation.endedAt).toLocaleString()}
              </span>
            ) : null}
          </p>
        </div>
      ) : null}
    </li>
  );
}

function FeedSkeleton() {
  return (
    <div className="flex flex-col divide-y divide-border/60">
      {Array.from({ length: 12 }, (_, index) => (
        <div key={index} className={cn(ROW, "h-9")}>
          <Skeleton className="size-1.5 rounded-full" />
          <Skeleton
            className="h-3.5"
            style={{ width: `${35 + ((index * 17) % 40)}%` }}
          />
          <Skeleton className="hidden h-3 w-20 md:block" />
          <Skeleton className="hidden h-3 w-14 md:block" />
          <Skeleton className="ml-auto hidden h-3 w-8 md:block" />
          <Skeleton className="ml-auto h-3 w-6" />
          <span />
        </div>
      ))}
    </div>
  );
}

export function OperationsFeed() {
  const url = useUrlState();
  const feed = useQuery(operationsFeedQuery, ALL, { intervalMs: 5_000 });
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const all = feed.data ?? [];
  const now = useNow(
    1_000,
    all.some((operation) => operation.endedAt === null),
  );

  const query = url.get("q");
  const statuses = url.getAll("status");
  const groups = url.getAll("group");
  const callers = url.getAll("caller");
  const verbs = url.getAll("verb");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);

  if (!feed.data) {
    return (
      <ConsolePage className="gap-6">
        {feed.error ? (
          <LoadFailure
            error={feed.error}
            unreachable={feed.unreachable}
            onRetry={() => void feed.reload()}
          />
        ) : (
          <>
            <div className="h-9" />
            <FeedSkeleton />
          </>
        )}
      </ConsolePage>
    );
  }

  const filtered = all.filter(
    (operation) =>
      (statuses.length === 0 || statuses.includes(operation.status)) &&
      (groups.length === 0 ||
        (operation.group !== null && groups.includes(operation.group))) &&
      (callers.length === 0 || callers.includes(operation.caller)) &&
      (verbs.length === 0 || verbs.includes(operationVerb(operation.action))) &&
      matchesQuery(query, operationText(operation)),
  );
  const sorted = sortRows(filtered, sort, (operation, key) => {
    switch (key) {
      case "target":
        return targetOf(operation).name;
      case "group":
        return operation.group;
      case "started":
        return Date.parse(operation.startedAt);
      case "duration":
        return operationDuration(operation, now);
    }
  });
  const { running, finished } = splitOperations(sorted);
  const shownFinished = finished.slice(0, Math.max(0, limit - running.length));
  const onSort = (key: SortKey) =>
    url.set({
      sort: formatSort(toggleSort(sort, key, ["started", "duration"])),
    });
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const seenGroups = [
    ...new Set(all.flatMap((operation) => operation.group ?? [])),
  ].sort();
  const seenVerbs = [
    ...new Set(all.map((operation) => operationVerb(operation.action))),
  ].sort();
  const count = (
    pick: (operation: Operation) => string | null,
    value: string,
  ) => all.filter((operation) => pick(operation) === value).length;

  const rows = (list: Operation[]) => (
    <ul className="flex flex-col divide-y divide-border/60">
      {list.map((operation) => (
        <OperationRow
          key={operation.id}
          operation={operation}
          now={now}
          expanded={expanded.has(operation.id)}
          onToggle={() => toggle(operation.id)}
        />
      ))}
    </ul>
  );

  return (
    <ConsolePage className="gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          url.set({ q: value });
        }}
        placeholder="Search target, error, caller"
        shown={filtered.length}
        total={all.length}
        facets={[
          {
            key: "status",
            label: "Status",
            options: OPERATION_STATUSES.filter((status) =>
              all.some((operation) => operation.status === status),
            ).map((status) => ({
              value: status,
              label: status,
              icon: <OperationDot status={status} />,
              hint: count((operation) => operation.status, status),
            })),
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
          {
            key: "verb",
            label: "Action",
            options: seenVerbs.map((verb) => ({
              value: verb,
              label: verb,
              hint: count((operation) => operationVerb(operation.action), verb),
            })),
            selected: verbs,
            onChange: (value) => url.set({ verb: value }),
          },
          {
            key: "group",
            label: "Group",
            options: seenGroups.map((group) => ({
              value: group,
              label: group,
              hint: count((operation) => operation.group, group),
            })),
            selected: groups,
            onChange: (value) => url.set({ group: value }),
          },
          {
            key: "caller",
            label: "Caller",
            options: PLATFORM_CALLERS.filter((caller) =>
              all.some((operation) => operation.caller === caller),
            ).map((caller) => ({
              value: caller,
              label: caller,
              icon: <CallerIcon caller={caller} />,
              hint: count((operation) => operation.caller, caller),
            })),
            selected: callers,
            onChange: (value) => url.set({ caller: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyState compact label="No operations" />
      ) : (
        <div className="flex flex-col gap-6">
          <div className={cn(ROW, "h-8 border-b")}>
            <span />
            <SortHeader column="target" sort={sort} onSort={onSort}>
              Target
            </SortHeader>
            <SortHeader
              column="group"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Group
            </SortHeader>
            <span className="hidden text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              Caller
            </span>
            <SortHeader
              column="duration"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Took
            </SortHeader>
            <SortHeader
              column="started"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Started
            </SortHeader>
            <span />
          </div>
          {running.length > 0 ? (
            <section className="-mt-4 flex flex-col gap-1">
              <SectionLabel count={running.length}>Running</SectionLabel>
              {rows(running)}
            </section>
          ) : null}
          {shownFinished.length > 0 ? (
            <section
              className={cn(
                "flex flex-col gap-1",
                running.length === 0 && "-mt-4",
              )}
            >
              {running.length > 0 ? (
                <SectionLabel count={finished.length}>Finished</SectionLabel>
              ) : null}
              {rows(shownFinished)}
            </section>
          ) : null}
          {finished.length > shownFinished.length ? (
            <div className="flex items-center justify-center border-t pt-4">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
              >
                Show{" "}
                {Math.min(PAGE_SIZE, finished.length - shownFinished.length)}{" "}
                more
              </Button>
            </div>
          ) : all.length >= FEED_CAP ? (
            <p className="border-t pt-3 text-center text-xs text-muted-foreground">
              Newest {FEED_CAP}
            </p>
          ) : null}
        </div>
      )}
    </ConsolePage>
  );
}
