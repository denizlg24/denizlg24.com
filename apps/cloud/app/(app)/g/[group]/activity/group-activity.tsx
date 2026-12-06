"use client";

import {
  ActivityList,
  ActivitySkeleton,
  useActivityFilters,
} from "@/components/console/activity-list";
import { FilterBar } from "@/components/console/filter-bar";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { groupActivityQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

export function GroupActivity({ group }: { group: string }) {
  const activity = useQuery(groupActivityQuery, group, { intervalMs: 30_000 });
  const entries = activity.data ?? [];
  const { query, setQuery, facets, filtered } = useActivityFilters(
    entries,
    "",
    false,
  );

  if (!activity.data && activity.error) {
    return (
      <ConsolePage>
        {activity.status === 404 ? (
          <p className="font-mono text-xs text-muted-foreground">
            /resourceGroups/{group} · Not found
          </p>
        ) : (
          <LoadFailure
            error={activity.error}
            unreachable={activity.unreachable}
            onRetry={() => void activity.reload()}
          />
        )}
      </ConsolePage>
    );
  }

  return (
    <ConsolePage className="gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={setQuery}
        placeholder="Search activity"
        facets={facets}
        shown={filtered.length}
        total={entries.length}
      />
      {activity.data ? (
        filtered.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {entries.length === 0 ? "—" : "No matches"}
          </p>
        ) : (
          <ActivityList entries={filtered} showGroup={false} />
        )
      ) : (
        <ActivitySkeleton rows={12} />
      )}
    </ConsolePage>
  );
}
