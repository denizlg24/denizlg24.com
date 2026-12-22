"use client";

import { DEPLOYMENT_KINDS } from "@repo/schemas/cloud";
import type { Resource } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { useEffect, useState } from "react";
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
import { siteDeploymentsQuery, siteKey } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const PAGE_SIZE = 50;
const DEFAULT_SORT: SortState<DeploymentSortKey> = {
  key: "created",
  desc: true,
};

/** A site's deploy runs, newest first; `?d=` marks one and scrolls to it. */
export function SiteDeploymentsTab({ resource }: { resource: Resource }) {
  const url = useUrlState();
  const now = useNow();
  const feed = useQuery(
    siteDeploymentsQuery,
    siteKey(resource.group, resource.name),
    { intervalMs: 15_000 },
  );
  const highlight = url.get("d") || null;
  const [limit, setLimit] = useState(PAGE_SIZE);
  const query = url.get("q");
  const statuses = url.getAll("status");
  const kinds = url.getAll("kind");
  const sort = parseSort(url.get("sort"), DEPLOYMENT_SORT_KEYS, DEFAULT_SORT);
  const loaded = feed.data !== undefined;

  useEffect(() => {
    if (!loaded || !highlight) return;
    document
      .getElementById(`deployment-${highlight}`)
      ?.scrollIntoView({ block: "center" });
  }, [loaded, highlight]);

  const all = feed.data ?? [];
  const filtered = all.filter(
    (item) =>
      (statuses.length === 0 || statuses.includes(item.status)) &&
      (kinds.length === 0 || kinds.includes(item.kind)) &&
      matchesQuery(query, deploymentText(item)),
  );
  const sorted = sortRows(filtered, sort, (item, key) =>
    deploymentSortValue(item, key, now),
  );
  const marked = highlight
    ? sorted.findIndex((item) => item.id === highlight)
    : -1;
  const shown = sorted.slice(0, Math.max(limit, marked + 1));

  return (
    <Section title="Deployments" count={feed.data ? all.length : undefined}>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search commit, branch"
        shown={filtered.length}
        total={all.length}
        facets={[
          statusFacet(all, statuses, (value) => url.set({ status: value })),
          {
            key: "kind",
            label: "Kind",
            options: DEPLOYMENT_KINDS.filter((kind) =>
              all.some((item) => item.kind === kind),
            ).map((kind) => ({
              value: kind,
              label: kind,
              hint: all.filter((item) => item.kind === kind).length,
            })),
            selected: kinds,
            onChange: (value) => url.set({ kind: value }),
          },
        ]}
      />
      {feed.error && !feed.data ? (
        <p role="alert" className="text-xs text-status-critical">
          {feed.error}
        </p>
      ) : !feed.data ? (
        <DeploymentSkeleton rows={10} />
      ) : filtered.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {all.length === 0 ? "—" : "No matches"}
        </p>
      ) : (
        <div className="flex flex-col">
          <DeploymentList
            items={shown}
            sort={sort}
            showSite={false}
            showGroup={false}
            highlight={highlight}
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
          ) : null}
        </div>
      )}
    </Section>
  );
}
