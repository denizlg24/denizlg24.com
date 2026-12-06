"use client";

import {
  type ActivityEntry,
  PLATFORM_CALLERS,
  parseResourceId,
} from "@repo/schemas/platform";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { describeAction, shortAge } from "@/lib/console/format";
import { kindOf, TYPE_LABEL } from "@/lib/console/kinds";
import { groupHref, resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import type { Facet } from "./filter-bar";
import { CallerIcon, KindIcon } from "./glyphs";
import { useNow } from "./use-now";
import { useUrlState } from "./use-url-state";

const ROW =
  "grid min-h-9 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 py-1.5 text-[13px] md:grid-cols-[1rem_minmax(0,1fr)_10rem_3.5rem] md:py-0";

function subjectOf(entry: ActivityEntry) {
  const parsed = entry.resourceId ? parseResourceId(entry.resourceId) : null;
  return {
    parsed,
    name: parsed?.names.join("/") ?? entry.group ?? "—",
    href: entry.resourceId ? resourceHref(entry.resourceId) : null,
  };
}

/** Search text for an entry: what it was on, who did it, what was done. */
export function activityText(entry: ActivityEntry): string[] {
  const { name } = subjectOf(entry);
  const { verb, type } = describeAction(entry.action);
  return [
    name,
    verb,
    entry.caller,
    entry.group ?? "",
    type ? TYPE_LABEL[type] : "",
  ];
}

/**
 * Filter state for an activity list, kept in the URL under `prefix` so two
 * lists on one page never share a query.
 */
export function useActivityFilters(
  entries: readonly ActivityEntry[],
  prefix: string,
  withGroup: boolean,
  withVerb = false,
) {
  const url = useUrlState();
  const query = url.get(`${prefix}q`);
  const callers = url.getAll(`${prefix}caller`);
  const groups = url.getAll(`${prefix}group`);
  const verbs = url.getAll(`${prefix}verb`);
  const verbOf = (entry: ActivityEntry) => describeAction(entry.action).verb;

  const seenGroups = [
    ...new Set(entries.flatMap((entry) => (entry.group ? [entry.group] : []))),
  ].sort();
  const seenCallers = PLATFORM_CALLERS.filter((caller) =>
    entries.some((entry) => entry.caller === caller),
  );

  const facets: Facet[] = [
    {
      key: "caller",
      label: "Caller",
      options: seenCallers.map((caller) => ({
        value: caller,
        label: caller,
        icon: <CallerIcon caller={caller} />,
        hint: entries.filter((entry) => entry.caller === caller).length,
      })),
      selected: callers,
      onChange: (value) => url.set({ [`${prefix}caller`]: value }),
    },
  ];
  if (withGroup) {
    facets.push({
      key: "group",
      label: "Group",
      options: seenGroups.map((group) => ({
        value: group,
        label: group,
        hint: entries.filter((entry) => entry.group === group).length,
      })),
      selected: groups,
      onChange: (value) => url.set({ [`${prefix}group`]: value }),
    });
  }

  if (withVerb) {
    const seenVerbs = [...new Set(entries.map(verbOf))].sort();
    facets.push({
      key: "verb",
      label: "Verb",
      options: seenVerbs.map((verb) => ({
        value: verb,
        label: verb,
        hint: entries.filter((entry) => verbOf(entry) === verb).length,
      })),
      selected: verbs,
      onChange: (value) => url.set({ [`${prefix}verb`]: value }),
    });
  }

  const filtered = entries.filter(
    (entry) =>
      (callers.length === 0 || callers.includes(entry.caller)) &&
      (verbs.length === 0 || verbs.includes(verbOf(entry))) &&
      (groups.length === 0 ||
        (entry.group !== null && groups.includes(entry.group))) &&
      matchesQuery(query, activityText(entry)),
  );

  return {
    query,
    setQuery: (value: string) => url.set({ [`${prefix}q`]: value }),
    facets,
    filtered,
  };
}

export function ActivityList({
  entries,
  showGroup = true,
}: {
  entries: readonly ActivityEntry[];
  showGroup?: boolean;
}) {
  const now = useNow();
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {entries.map((entry) => {
        const { parsed, name, href } = subjectOf(entry);
        const { verb, failed } = describeAction(entry.action);
        return (
          <li key={entry.id} className={ROW}>
            <span className="flex justify-center text-muted-foreground">
              <CallerIcon caller={entry.caller} />
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2">
              <span
                className={cn(
                  "shrink-0",
                  failed ? "text-status-critical" : "text-muted-foreground",
                )}
              >
                {verb}
                {failed ? " · failed" : ""}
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
              {parsed ? (
                <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                  {TYPE_LABEL[parsed.type]}
                </span>
              ) : null}
            </span>
            <span className="hidden min-w-0 truncate md:block">
              {showGroup && entry.group ? (
                <Link
                  href={groupHref(entry.group)}
                  className="font-mono text-xs text-muted-foreground hover:text-accent-strong"
                >
                  {entry.group}
                </Link>
              ) : null}
            </span>
            <time
              dateTime={entry.ts}
              title={new Date(entry.ts).toLocaleString()}
              className="text-right text-xs tabular-nums text-muted-foreground"
            >
              {shortAge(entry.ts, now)}
            </time>
          </li>
        );
      })}
    </ul>
  );
}

export function ActivitySkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="flex flex-col divide-y divide-border/60">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={ROW}>
          <Skeleton className="size-3.5 rounded-full" />
          <Skeleton
            className="h-3.5"
            style={{ width: `${40 + ((index * 17) % 35)}%` }}
          />
          <Skeleton className="hidden h-3 w-24 md:block" />
          <Skeleton className="ml-auto h-3 w-6" />
        </div>
      ))}
    </div>
  );
}
