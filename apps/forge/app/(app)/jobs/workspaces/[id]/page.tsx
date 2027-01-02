"use client";

import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
} from "@repo/console/page";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { ArmedButton } from "@repo/vivado-ui/armed-button";
import { RowsSkeleton } from "@repo/vivado-ui/marks";
import { Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { JobLists } from "@/components/jobs/job-lists";
import { RecordPage } from "@/components/jobs/record";
import { WorkspaceFiles } from "@/components/jobs/workspace-files";
import { Ago, MetaList } from "@/components/marks";
import { hostJobs, jobRoutes } from "@/lib/host-jobs";
import {
  ALL,
  invalidateJobs,
  jobsOverviewQuery,
  workspacesQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { IDLE_MS, useJobPages } from "@/lib/use-job-pages";

const CRUMBS = [{ href: jobRoutes.root, label: "Jobs" }];

function decode(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

export default function WorkspacePage() {
  const id = decode(useParams<{ id: string }>().id);
  const router = useRouter();
  const url = useUrlState();
  const workspaces = useQuery(workspacesQuery, ALL, { intervalMs: IDLE_MS });
  const overview = useQuery(jobsOverviewQuery, ALL, { intervalMs: IDLE_MS });
  const list = useJobPages(id);
  const workspace = workspaces.data?.workspaces.find((each) => each.id === id);

  if (!workspace) {
    return (
      <ConsolePage>
        <ConsoleTitle
          crumbs={CRUMBS}
          title={<span className="break-all">{id}</span>}
        />
        {workspaces.loading ? (
          <Skeleton className="h-80 w-full" />
        ) : (
          <LoadFailure
            error={workspaces.error ?? "Not found"}
            onRetry={() => void workspaces.reload()}
          />
        )}
      </ConsolePage>
    );
  }

  const tab = url.get("tab") === "jobs" ? "jobs" : "files";
  const jobs = list.jobs ?? [];
  const active = list.jobs
    ? jobs.filter((job) => job.status === "running" || job.status === "queued")
        .length
    : workspace.activeJobs;
  return (
    <RecordPage
      fill={tab === "files"}
      heading={
        <ConsoleTitle
          crumbs={CRUMBS}
          title={<span className="break-all">{id}</span>}
          actions={
            <>
              <ArmedButton
                compact
                label="Delete workspace"
                icon={<Trash2 />}
                disabled={active > 0}
                onConfirm={async () => {
                  await hostJobs.removeWorkspace(id);
                  invalidateJobs();
                  router.push(jobRoutes.root);
                }}
              />
              <Button asChild size="sm">
                <Link
                  href={jobRoutes.new({ workspace: id })}
                  aria-label="New job here"
                >
                  <Plus />
                  New job
                </Link>
              </Button>
            </>
          }
          meta={
            <MetaList
              items={[
                active > 0 ? <span key="active">{active} active</span> : null,
                <span key="created">
                  created <Ago value={workspace.createdAt} suffix />
                </span>,
              ]}
            />
          }
        />
      }
      tabs={{
        value: tab,
        onChange: (value) => url.set({ tab: value === "files" ? null : value }),
        items: [
          { value: "files", label: "Files" },
          {
            value: "jobs",
            label: "Jobs",
            count: list.jobs ? list.total : undefined,
          },
        ],
      }}
    >
      {tab === "files" ? (
        <WorkspaceFiles
          workspaceId={id}
          live={jobs.some((job) => job.status === "running")}
        />
      ) : !list.jobs ? (
        list.error ? (
          <LoadFailure error={list.error} onRetry={() => void list.reload()} />
        ) : (
          <RowsSkeleton rows={5} />
        )
      ) : jobs.length === 0 ? (
        <EmptyLine label="No jobs" />
      ) : (
        <>
          <JobLists
            jobs={jobs}
            queueLength={overview.data?.queued ?? 0}
            paused={overview.data?.paused ?? false}
            showWorkspace={false}
          />
          {list.loadMore || list.loadingMore ? (
            <Button
              variant="ghost"
              size="sm"
              className="self-start"
              disabled={list.loadingMore}
              onClick={() => list.loadMore?.()}
            >
              Older
            </Button>
          ) : null}
        </>
      )}
    </RecordPage>
  );
}
