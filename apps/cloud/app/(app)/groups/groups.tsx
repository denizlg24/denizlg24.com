"use client";

import { Button } from "@repo/ui/button";
import { EmptyState } from "@repo/ui/empty-state";
import { FilterTabs } from "@repo/ui/toolbar";
import { Plus } from "lucide-react";
import Link from "next/link";
import { FilterBar } from "@/components/console/filter-bar";
import { HealthDot } from "@/components/console/glyphs";
import { GroupMatrix, MatrixSkeleton } from "@/components/console/group-matrix";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { useUrlState } from "@/components/console/use-url-state";
import {
  buildMatrix,
  compareStages,
  type Health,
  type MatrixSort,
  summarizeGroups,
} from "@/lib/console/estate";
import { matchesQuery } from "@/lib/console/search";
import { ALL, estateQuery, groupsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const HEALTH_OPTIONS: { value: Health; label: string }[] = [
  { value: "failed", label: "Failed" },
  { value: "busy", label: "In progress" },
  { value: "good", label: "Healthy" },
  { value: "empty", label: "Empty" },
];

function isMatrixSort(value: string): value is MatrixSort {
  return value === "name" || value === "recent";
}

export function Groups() {
  const url = useUrlState();
  const groups = useQuery(groupsQuery, ALL, { intervalMs: 60_000 });
  const estate = useQuery(estateQuery, ALL, { intervalMs: 30_000 });

  const query = url.get("q");
  const health = url.getAll("health");
  const stages = url.getAll("stage");
  const sortParam = url.get("sort");
  const sort: MatrixSort = isMatrixSort(sortParam) ? sortParam : "name";

  if (!(groups.data && estate.data)) {
    if (groups.error || estate.error) {
      return (
        <ConsolePage>
          <LoadFailure
            error={groups.error ?? estate.error}
            unreachable={groups.unreachable || estate.unreachable}
            onRetry={() => {
              void groups.reload();
              void estate.reload();
            }}
          />
        </ConsolePage>
      );
    }
    return (
      <ConsolePage>
        <div className="h-9" />
        <MatrixSkeleton rows={14} />
      </ConsolePage>
    );
  }

  const summaries = summarizeGroups(groups.data, estate.data);
  const seenStages = [
    ...new Set(summaries.flatMap((summary) => summary.stage ?? [])),
  ].sort(compareStages);
  const filtered = summaries.filter(
    (summary) =>
      (health.length === 0 || health.includes(summary.health)) &&
      (stages.length === 0 ||
        (summary.stage !== null && stages.includes(summary.stage))) &&
      matchesQuery(query, [
        summary.group.name,
        ...Object.entries(summary.group.tags).map(
          ([key, value]) => `${key}=${value}`,
        ),
        ...Object.values(summary.group.tags),
      ]),
  );
  const matrix = buildMatrix(filtered, sort);

  return (
    <ConsolePage className="gap-6">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search groups, products, tags"
        shown={filtered.length}
        total={summaries.length}
        facets={[
          {
            key: "health",
            label: "Health",
            options: HEALTH_OPTIONS.filter((option) =>
              summaries.some((summary) => summary.health === option.value),
            ).map((option) => ({
              ...option,
              icon: <HealthDot health={option.value} />,
              hint: summaries.filter(
                (summary) => summary.health === option.value,
              ).length,
            })),
            selected: health,
            onChange: (value) => url.set({ health: value }),
          },
          {
            key: "stage",
            label: "Stage",
            options: seenStages.map((stage) => ({
              value: stage,
              label: stage,
              hint: summaries.filter((summary) => summary.stage === stage)
                .length,
            })),
            selected: stages,
            onChange: (value) => url.set({ stage: value }),
          },
        ]}
      >
        <Button size="sm" asChild className="order-last ml-2">
          <Link href="/new?type=group">
            <Plus />
            New group
          </Link>
        </Button>
        <FilterTabs
          value={sort}
          onChange={(value) =>
            url.set({ sort: value === "name" ? null : value })
          }
          options={[
            { value: "name", label: "Name" },
            { value: "recent", label: "Recent" },
          ]}
        />
      </FilterBar>
      {filtered.length === 0 ? (
        <EmptyState compact label="No groups" />
      ) : (
        <GroupMatrix matrix={matrix} />
      )}
    </ConsolePage>
  );
}
