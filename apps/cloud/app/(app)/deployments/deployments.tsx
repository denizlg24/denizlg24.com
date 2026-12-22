"use client";

import { DEPLOYMENT_KINDS } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { EmptyState } from "@repo/ui/empty-state";
import { useState } from "react";
import {
  DEPLOYMENT_SORT_KEYS,
  DeploymentList,
  DeploymentSkeleton,
  type DeploymentSortKey,
  deploymentSortValue,
  deploymentText,
  statusFacet,
} from "@/components/console/deployment-list";
import { FilterBar } from "@/components/console/filter-bar";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { matchesQuery } from "@/lib/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@/lib/console/sort";
import { ALL, deploymentsFeedQuery, FEED_CAP } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const PAGE_SIZE = 50;
const DEFAULT_SORT: SortState<DeploymentSortKey> = {
  key: "created",
  desc: true,
};

export function DeploymentsFeed() {
  const url = useUrlState();
  const now = useNow();
  const feed = useQuery(deploymentsFeedQuery, ALL, { intervalMs: 15_000 });
  const [limit, setLimit] = useState(PAGE_SIZE);

  const query = url.get("q");
  const statuses = url.getAll("status");
  const groups = url.getAll("group");
  const sites = url.getAll("site");
  const kinds = url.getAll("kind");
  const sort = parseSort(url.get("sort"), DEPLOYMENT_SORT_KEYS, DEFAULT_SORT);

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
            <DeploymentSkeleton />
          </>
        )}
      </ConsolePage>
    );
  }

  const all = feed.data;
  const filtered = all.filter(
    (item) =>
      (statuses.length === 0 || statuses.includes(item.status)) &&
      (groups.length === 0 || groups.includes(item.group)) &&
      (sites.length === 0 || sites.includes(item.siteId)) &&
      (kinds.length === 0 || kinds.includes(item.kind)) &&
      matchesQuery(query, deploymentText(item)),
  );
  const sorted = sortRows(filtered, sort, (item, key) =>
    deploymentSortValue(item, key, now),
  );
  const shown = sorted.slice(0, limit);
  const count = <T,>(values: T[], value: T) =>
    values.filter((entry) => entry === value).length;
  const seenGroups = [...new Set(all.map((item) => item.group))].sort();
  const seenSites = [...new Set(all.map((item) => item.siteId))];
  const siteLabel = (siteId: string) => {
    const item = all.find((entry) => entry.siteId === siteId);
    return item ? item.site : siteId;
  };

  return (
    <ConsolePage className="gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          url.set({ q: value });
        }}
        placeholder="Search site, commit, branch"
        shown={filtered.length}
        total={all.length}
        facets={[
          statusFacet(all, statuses, (value) => url.set({ status: value })),
          {
            key: "group",
            label: "Group",
            options: seenGroups.map((group) => ({
              value: group,
              label: group,
              hint: count(
                all.map((item) => item.group),
                group,
              ),
            })),
            selected: groups,
            onChange: (value) => url.set({ group: value }),
          },
          {
            key: "site",
            label: "Site",
            options: seenSites
              .map((siteId) => {
                const item = all.find((entry) => entry.siteId === siteId);
                return {
                  value: siteId,
                  label: siteLabel(siteId),
                  keywords: item ? [item.group] : [],
                  hint: item?.group,
                };
              })
              .sort((a, b) => a.label.localeCompare(b.label)),
            selected: sites,
            onChange: (value) => url.set({ site: value }),
          },
          {
            key: "kind",
            label: "Kind",
            options: DEPLOYMENT_KINDS.filter((kind) =>
              all.some((item) => item.kind === kind),
            ).map((kind) => ({
              value: kind,
              label: kind,
              hint: count(
                all.map((item) => item.kind),
                kind,
              ),
            })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyState compact label="No deployments" />
      ) : (
        <div className="flex flex-col">
          <DeploymentList
            items={shown}
            sort={sort}
            onSort={(key) =>
              url.set({
                sort: formatSort(
                  toggleSort(sort, key, ["created", "duration"]),
                ),
              })
            }
          />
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
