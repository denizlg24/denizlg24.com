"use client";

import { Button } from "@repo/ui/button";
import { EmptyState } from "@repo/ui/empty-state";
import { FilterTabs } from "@repo/ui/toolbar";
import { useState } from "react";
import {
  ActivityList,
  ActivitySkeleton,
  useActivityFilters,
} from "@/components/console/activity-list";
import { FilterBar } from "@/components/console/filter-bar";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { useUrlState } from "@/components/console/use-url-state";
import { ALL, activityFeedQuery, FEED_CAP } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const PAGE_SIZE = 100;

type Order = "newest" | "oldest";

export function ActivityFeed() {
  const url = useUrlState();
  const activity = useQuery(activityFeedQuery, ALL, { intervalMs: 30_000 });
  const [limit, setLimit] = useState(PAGE_SIZE);
  const entries = activity.data ?? [];
  const { query, setQuery, facets, filtered } = useActivityFilters(
    entries,
    "",
    true,
    true,
  );
  const order: Order = url.get("order") === "oldest" ? "oldest" : "newest";
  const ordered = order === "oldest" ? [...filtered].reverse() : filtered;
  const shown = ordered.slice(0, limit);

  if (!activity.data && activity.error) {
    return (
      <ConsolePage>
        <LoadFailure
          error={activity.error}
          unreachable={activity.unreachable}
          onRetry={() => void activity.reload()}
        />
      </ConsolePage>
    );
  }

  return (
    <ConsolePage className="gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          setQuery(value);
        }}
        placeholder="Search activity"
        facets={facets}
        shown={filtered.length}
        total={entries.length}
      >
        <FilterTabs
          value={order}
          onChange={(value) =>
            url.set({ order: value === "newest" ? null : value })
          }
          options={[
            { value: "newest", label: "Newest" },
            { value: "oldest", label: "Oldest" },
          ]}
        />
      </FilterBar>
      {activity.data ? (
        filtered.length === 0 ? (
          <EmptyState compact label="No activity" />
        ) : (
          <div className="flex flex-col">
            <ActivityList entries={shown} />
            {ordered.length > shown.length ? (
              <div className="flex items-center justify-center border-t pt-4">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLimit((current) => current + PAGE_SIZE)}
                >
                  Show {Math.min(PAGE_SIZE, ordered.length - shown.length)} more
                </Button>
              </div>
            ) : entries.length >= FEED_CAP ? (
              <p className="border-t pt-3 text-center text-xs text-muted-foreground">
                Newest {FEED_CAP}
              </p>
            ) : null}
          </div>
        )
      ) : (
        <ActivitySkeleton rows={16} />
      )}
    </ConsolePage>
  );
}
