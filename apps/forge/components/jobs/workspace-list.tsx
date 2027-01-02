"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsoleSection,
  EmptyLine,
  LoadFailure,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { RowsSkeleton } from "@repo/vivado-ui/marks";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Ago, Dot } from "@/components/marks";
import { jobRoutes } from "@/lib/host-jobs";
import { jobTitle } from "@/lib/job-format";
import { ALL, workspacesQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { IDLE_MS } from "@/lib/use-job-pages";
import { JobDot } from "./marks";
import { WorkspaceCreate } from "./workspace-create";

const SEARCH_FROM = 8;
const ROW =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_3rem] items-center gap-x-5 py-1.5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_5rem_4rem]";

export function WorkspaceList() {
  const router = useRouter();
  const url = useUrlState();
  const [creating, setCreating] = useState(false);
  const list = useQuery(workspacesQuery, ALL, { intervalMs: IDLE_MS });
  const all = list.data?.workspaces ?? [];
  const query = url.get("ws");
  const shown = all.filter((workspace) => matchesQuery(query, [workspace.id]));
  return (
    <ConsoleSection
      label="Workspaces"
      count={list.data ? all.length : undefined}
      actions={
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={creating}
          onClick={() => setCreating(!creating)}
        >
          <Plus />
          New workspace
        </Button>
      }
    >
      {creating ? (
        <WorkspaceCreate
          taken={all.map((workspace) => workspace.id)}
          onCancel={() => setCreating(false)}
          onCreated={({ workspace, cloneJob }) =>
            router.push(
              cloneJob
                ? jobRoutes.job(cloneJob.id)
                : jobRoutes.workspace(workspace.id),
            )
          }
        />
      ) : null}
      {all.length > SEARCH_FROM ? (
        <FilterBar
          compact
          query={query}
          onQueryChange={(value) => url.set({ ws: value })}
          placeholder="Search workspaces"
          shown={shown.length}
          total={all.length}
        />
      ) : null}
      {!list.data ? (
        list.error ? (
          <LoadFailure error={list.error} onRetry={() => void list.reload()} />
        ) : (
          <RowsSkeleton rows={3} />
        )
      ) : shown.length === 0 ? (
        <EmptyLine label={all.length === 0 ? "No workspaces" : "No matches"} />
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {shown.map(({ id, activeJobs, lastJob, createdAt }) => (
            <li key={id} className={TABLE_ROW}>
              <div className={ROW}>
                <Link
                  href={jobRoutes.workspace(id)}
                  className={cn(ROW_LINK, "font-mono")}
                >
                  {id}
                </Link>
                <span className="hidden min-w-0 items-center gap-2.5 text-xs text-muted-foreground md:flex">
                  {lastJob ? (
                    <>
                      <JobDot job={lastJob} />
                      <span className="truncate">{jobTitle(lastJob)}</span>
                    </>
                  ) : (
                    "—"
                  )}
                </span>
                <span className="hidden items-center justify-end gap-2 text-xs tabular-nums text-muted-foreground md:flex">
                  {activeJobs > 0 ? (
                    <>
                      <Dot tone="info" />
                      {activeJobs} active
                    </>
                  ) : null}
                </span>
                <span className="text-right text-xs text-muted-foreground">
                  <Ago
                    value={
                      lastJob
                        ? (lastJob.finishedAt ??
                          lastJob.startedAt ??
                          lastJob.createdAt)
                        : createdAt
                    }
                  />
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </ConsoleSection>
  );
}
