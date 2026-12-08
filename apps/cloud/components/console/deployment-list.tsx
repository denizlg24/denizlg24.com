"use client";

import {
  DEPLOYMENT_STATUSES,
  type DeploymentStatus,
} from "@repo/schemas/cloud";
import type { DeploymentFeedItem } from "@repo/schemas/platform";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { FrameworkMark, frameworkOf } from "@/components/marks";
import { ShotThumb } from "@/components/product/screenshot";
import {
  branchOf,
  type DeploymentTone,
  deploymentDuration,
  deploymentTone,
  isOpenDeployment,
  shortSha,
} from "@/lib/console/feeds";
import { shortAge, shortDuration } from "@/lib/console/format";
import {
  deploymentHref,
  groupHref,
  resourceTabHref,
} from "@/lib/console/routes";
import type { SortState } from "@/lib/console/sort";
import { ALL, estateQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import type { Facet } from "./filter-bar";
import { SortHeader } from "./sort-header";
import { useNow } from "./use-now";

export const DEPLOYMENT_SORT_KEYS = [
  "site",
  "group",
  "branch",
  "duration",
  "created",
] as const;
export type DeploymentSortKey = (typeof DEPLOYMENT_SORT_KEYS)[number];

const TONE_DOT: Record<DeploymentTone, string> = {
  good: "bg-status-good",
  critical: "bg-status-critical",
  busy: "bg-status-warning animate-pulse",
  muted: "bg-muted-foreground/40",
};

const TONE_TEXT: Record<DeploymentTone, string> = {
  good: "text-muted-foreground",
  critical: "text-status-critical",
  busy: "text-status-warning",
  muted: "text-muted-foreground/80",
};

export function DeploymentDot({ status }: { status: DeploymentStatus }) {
  return (
    <span
      role="img"
      aria-label={status}
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        TONE_DOT[deploymentTone(status)],
      )}
    />
  );
}

export function deploymentSortValue(
  item: DeploymentFeedItem,
  key: DeploymentSortKey,
  now: number,
): string | number | null {
  switch (key) {
    case "site":
      return item.site;
    case "group":
      return item.group;
    case "branch":
      return branchOf(item.gitRef);
    case "duration":
      return deploymentDuration(item, now);
    case "created":
      return Date.parse(item.createdAt);
  }
}

export function deploymentText(item: DeploymentFeedItem): string[] {
  return [
    item.site,
    item.group,
    item.gitSha,
    item.gitMessage ?? "",
    branchOf(item.gitRef),
    item.status,
    item.kind,
    item.hostname,
  ];
}

/** Facet over the statuses present, in lifecycle order, with counts. */
export function statusFacet(
  items: readonly DeploymentFeedItem[],
  selected: readonly string[],
  onChange: (value: string[]) => void,
): Facet {
  return {
    key: "status",
    label: "Status",
    options: DEPLOYMENT_STATUSES.filter((status) =>
      items.some((item) => item.status === status),
    ).map((status) => ({
      value: status,
      label: status,
      icon: <DeploymentDot status={status} />,
      hint: items.filter((item) => item.status === status).length,
    })),
    selected,
    onChange,
  };
}

// Tailwind needs whole class names in source; these are the four layouts.
const GRIDS: Record<string, string> = {
  "true-true":
    "md:grid-cols-[0.375rem_minmax(0,14rem)_minmax(0,9rem)_minmax(0,1fr)_minmax(0,7rem)_4.5rem_3.5rem]",
  "true-false":
    "md:grid-cols-[0.375rem_minmax(0,14rem)_minmax(0,1fr)_minmax(0,7rem)_4.5rem_3.5rem]",
  "false-true":
    "md:grid-cols-[0.375rem_minmax(0,9rem)_minmax(0,1fr)_minmax(0,7rem)_4.5rem_3.5rem]",
  "false-false":
    "md:grid-cols-[0.375rem_minmax(0,1fr)_minmax(0,7rem)_4.5rem_3.5rem]",
};

function gridFor(showSite: boolean, showGroup: boolean): string {
  return GRIDS[`${showSite}-${showGroup}`] ?? "";
}

const BASE =
  "grid grid-cols-[0.375rem_minmax(0,1fr)_3rem] items-center gap-x-3 md:gap-x-4";

export function DeploymentList({
  items,
  sort,
  onSort,
  showSite = true,
  showGroup = true,
  highlight = null,
}: {
  items: readonly DeploymentFeedItem[];
  sort: SortState<DeploymentSortKey>;
  onSort: (key: DeploymentSortKey) => void;
  showSite?: boolean;
  showGroup?: boolean;
  /** A deployment id to mark, from `?d=`. */
  highlight?: string | null;
}) {
  const now = useNow(10_000);
  const estate = useQuery(estateQuery, showSite ? ALL : null);
  const frameworks = new Map(
    (estate.data ?? []).map((resource) => [resource.id, frameworkOf(resource)]),
  );
  const grid = cn(BASE, gridFor(showSite, showGroup));
  return (
    <div className="flex flex-col">
      <div className={cn(grid, "h-8 border-b")}>
        <span />
        {showSite ? (
          <SortHeader column="site" sort={sort} onSort={onSort}>
            Site
          </SortHeader>
        ) : null}
        {showGroup ? (
          <SortHeader
            column="group"
            sort={sort}
            onSort={onSort}
            className="hidden md:inline-flex"
          >
            Group
          </SortHeader>
        ) : null}
        <span
          className={cn(
            "text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase",
            showSite ? "hidden md:block" : "",
          )}
        >
          Commit
        </span>
        <SortHeader
          column="branch"
          sort={sort}
          onSort={onSort}
          className="hidden md:inline-flex"
        >
          Branch
        </SortHeader>
        <SortHeader
          column="duration"
          sort={sort}
          onSort={onSort}
          align="end"
          className="hidden md:inline-flex"
        >
          Took
        </SortHeader>
        <SortHeader column="created" sort={sort} onSort={onSort} align="end">
          Age
        </SortHeader>
      </div>
      <ul className="flex flex-col divide-y divide-border/60">
        {items.map((item) => {
          const tone = deploymentTone(item.status);
          const duration = deploymentDuration(item, now);
          const href =
            deploymentHref(item.siteId, item.id) ??
            `${resourceTabHref(item.siteId, "deployments") ?? groupHref(item.group)}?d=${item.id}`;
          // Without a site column the commit is the row's link.
          const commit = (
            <span className="flex min-w-0 items-baseline gap-2">
              {showSite ? (
                <span className="shrink-0 font-mono text-xs text-foreground">
                  {shortSha(item.gitSha)}
                </span>
              ) : (
                <Link
                  href={href}
                  className="shrink-0 font-mono text-xs text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
                >
                  {shortSha(item.gitSha)}
                </Link>
              )}
              <span className="min-w-0 truncate text-[13px] text-muted-foreground">
                {item.gitMessage ?? "—"}
              </span>
            </span>
          );
          return (
            <li
              key={item.id}
              id={`deployment-${item.id}`}
              className={cn(
                "relative -mx-2 px-2 transition-colors hover:bg-surface/60 has-[a:focus-visible]:bg-surface/70",
                highlight === item.id && "bg-surface/80 dark:bg-surface",
              )}
            >
              <div
                className={cn(
                  grid,
                  showSite ? "min-h-12 py-1.5" : "min-h-9 py-1.5 md:py-0",
                )}
              >
                <DeploymentDot status={item.status} />
                {showSite ? (
                  <span className="flex min-w-0 items-center gap-3">
                    <ShotThumb
                      siteId={item.siteId}
                      deploymentId={item.id}
                      captured={item.screenshot}
                      framework={frameworks.get(item.siteId) ?? null}
                      markSize={null}
                      className="w-14"
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-center gap-2">
                        <FrameworkMark
                          framework={frameworks.get(item.siteId)}
                          size="sm"
                          className="text-accent-strong"
                        />
                        <Link
                          href={href}
                          className="truncate text-[13px] font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
                        >
                          {item.site}
                        </Link>
                      </span>
                      <span className="min-w-0 md:hidden">{commit}</span>
                    </span>
                  </span>
                ) : null}
                {showGroup ? (
                  <span className="relative z-10 hidden min-w-0 md:block">
                    <Link
                      href={groupHref(item.group)}
                      className="truncate font-mono text-xs text-muted-foreground hover:text-accent-strong"
                    >
                      {item.group}
                    </Link>
                  </span>
                ) : null}
                <span className={cn("min-w-0", showSite && "hidden md:block")}>
                  {commit}
                  {showSite ? null : (
                    <span className="flex gap-2 text-xs text-muted-foreground md:hidden">
                      <span className={TONE_TEXT[tone]}>{item.status}</span>
                      <span className="font-mono">{branchOf(item.gitRef)}</span>
                    </span>
                  )}
                </span>
                <span className="hidden min-w-0 items-center gap-1.5 md:flex">
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {branchOf(item.gitRef)}
                  </span>
                  {item.kind !== "production" ? (
                    <span className="shrink-0 text-[11px] text-muted-foreground/80">
                      {item.kind}
                    </span>
                  ) : null}
                </span>
                <span
                  className={cn(
                    "hidden text-right text-xs tabular-nums md:block",
                    TONE_TEXT[tone],
                  )}
                  title={item.status}
                >
                  {isOpenDeployment(item.status) || item.status === "failed"
                    ? item.status
                    : duration === null
                      ? "—"
                      : shortDuration(duration)}
                </span>
                <time
                  dateTime={item.createdAt}
                  title={new Date(item.createdAt).toLocaleString()}
                  className="text-right text-xs tabular-nums text-muted-foreground"
                >
                  {shortAge(item.createdAt, now)}
                </time>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function DeploymentSkeleton({ rows = 14 }: { rows?: number }) {
  return (
    <div className="flex flex-col divide-y divide-border/60">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={cn(BASE, GRIDS["true-true"], "h-9")}>
          <Skeleton className="size-1.5 rounded-full" />
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="hidden h-3 w-20 md:block" />
          <Skeleton
            className="hidden h-3 md:block"
            style={{ width: `${40 + ((index * 23) % 45)}%` }}
          />
          <Skeleton className="hidden h-3 w-12 md:block" />
          <Skeleton className="ml-auto hidden h-3 w-10 md:block" />
          <Skeleton className="ml-auto h-3 w-6" />
        </div>
      ))}
    </div>
  );
}
