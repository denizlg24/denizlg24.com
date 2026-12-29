"use client";

import type {
  VivadoDesignPatch,
  VivadoGit,
  VivadoProject,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { ArrowDownToLine, CircuitBoard, Loader2, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ArmedButton } from "./armed-button";
import { Compare } from "./compare";
import { remoteName, remoteWebUrl } from "./design";
import { DesignForm } from "./design-form";
import { type Drafts, FilesTab } from "./files-tab";
import { FilterBar } from "./filter-bar";
import { shortCommit } from "./format";
import { type FrameProps, useVivado } from "./host";
import { JobPages, useJobPages } from "./job-table";
import { FLOW_LABEL, jobTrend, STATUS_LABEL } from "./jobs";
import { Ago, LoadFailure, RowsSkeleton, useAction } from "./marks";
import { Picker } from "./picker";
import {
  ACTIVE_MS,
  branchesQuery,
  filesQuery,
  IDLE_MS,
  projectQuery,
  projectsQuery,
  useVivadoQuery,
} from "./query";
import { RunBar } from "./run-bar";
import { ProjectTerminal } from "./terminals";
import { TrendCharts } from "./trend";
import { useUrlState } from "./use-url-state";

const TABS = ["jobs", "design", "files", "shell", "tcl"] as const;
type ProjectTab = (typeof TABS)[number];
const TAB_LABEL: Record<ProjectTab, string> = {
  jobs: "Jobs",
  design: "Design",
  files: "Files",
  shell: "Shell",
  tcl: "Tcl",
};

export const FLOW_OPTIONS = Object.entries(FLOW_LABEL).map(
  ([value, label]) => ({ value, label }),
);
export const STATUS_OPTIONS = Object.entries(STATUS_LABEL).map(
  ([value, label]) => ({ value, label }),
);

function GitMeta({ project, git }: { project: VivadoProject; git: VivadoGit }) {
  const { client, openExternal } = useVivado();
  const { pending, run } = useAction();
  const branches = useVivadoQuery(branchesQuery, project.id);
  const url = remoteWebUrl(git.remote);

  const pull = (ref?: string) =>
    run(async () => {
      const next = await client.post<VivadoProject>(
        `projects/${encodeURIComponent(project.id)}/pull`,
        ref ? { ref } : {},
      );
      projectQuery.prime(project.id, next);
      filesQuery.invalidate(client, project.id);
      branchesQuery.invalidate(client, project.id);
      const moved = next.git?.commit !== git.commit;
      toast.success(
        moved
          ? `${next.git?.branch ?? "HEAD"} at ${shortCommit(next.git?.commit)}`
          : "Up to date",
      );
    });

  return (
    <>
      <Picker
        variant="quiet"
        label="Branch"
        placeholder="detached"
        value={git.branch}
        disabled={pending}
        emptyLabel={branches.error ?? "No matches"}
        options={[
          ...(branches.data?.branches ?? []).map((name) => ({
            value: name,
            group: "Branches",
          })),
          ...(branches.data?.tags ?? []).map((name) => ({
            value: name,
            group: "Tags",
          })),
        ]}
        onChange={(ref) => {
          if (ref && ref !== git.branch) void pull(ref);
        }}
        className="-ml-2 max-w-56"
      />
      {git.commit ? (
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="font-mono">{shortCommit(git.commit)}</span>
          <span className="max-w-72 truncate">{git.subject}</span>
        </span>
      ) : null}
      {git.dirty ? <span className="text-accent-strong">dirty</span> : null}
      {git.remote ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => void pull()}
          >
            {pending ? (
              <Loader2 className="animate-spin" />
            ) : (
              <ArrowDownToLine />
            )}
            {git.behind ? `Pull ${git.behind}` : "Pull"}
          </Button>
          {url ? (
            <button
              type="button"
              onClick={() => void openExternal(url)}
              className="truncate rounded-sm underline-offset-4 hover:text-accent-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              {remoteName(git.remote)}
            </button>
          ) : (
            <span className="truncate">{git.remote}</span>
          )}
        </>
      ) : null}
    </>
  );
}

function JobsTab({ projectId }: { projectId: string }) {
  const url = useUrlState();
  const pages = useJobPages({
    project: projectId,
    q: url.get("q"),
    status: url.get("status"),
    flow: url.get("flow"),
  });
  const selection = url.getAll("compare").slice(0, 2);
  const [left, right] = (pages.jobs ?? [])
    .filter((job) => selection.includes(job.id))
    .reverse();
  const trend = jobTrend(pages.jobs ?? []);

  return (
    <>
      {left && right ? (
        <Compare
          left={left}
          right={right}
          onClose={() => url.set({ compare: null })}
        />
      ) : trend ? (
        <Section title="Trend">
          <TrendCharts trend={trend} />
        </Section>
      ) : null}
      <Section title="History">
        <FilterBar
          facets={[
            { key: "flow", label: "Flow", options: FLOW_OPTIONS },
            { key: "status", label: "Status", options: STATUS_OPTIONS },
          ]}
        />
        <JobPages
          pages={pages}
          selection={selection}
          onToggle={(id) =>
            url.set({
              compare: selection.includes(id)
                ? selection.filter((other) => other !== id)
                : [...selection.slice(-1), id],
            })
          }
        />
      </Section>
    </>
  );
}

function ReadyProject({
  project,
  frame,
  tab,
}: {
  project: VivadoProject;
  frame: Omit<FrameProps, "children">;
  tab: ProjectTab;
}) {
  const { client, Frame } = useVivado();
  const [drafts, setDrafts] = useState<Drafts>({});
  const files = useVivadoQuery(
    filesQuery,
    tab === "shell" || tab === "tcl" ? null : project.id,
    { interval: IDLE_MS, refreshKey: project.git?.commit ?? undefined },
  );

  // One PATCH at a time, so an older answer never lands over a newer one.
  const saving = useRef<Promise<void>>(Promise.resolve());
  const save = (design: VivadoDesignPatch) => {
    const saved = saving.current.then(async () => {
      const next = await client.patch<VivadoProject>(
        `projects/${encodeURIComponent(project.id)}`,
        { design },
      );
      projectQuery.prime(project.id, next);
      filesQuery.invalidate(client, project.id);
    });
    saving.current = saved.catch(() => undefined);
    return saved;
  };

  if (tab === "files") {
    return (
      <Frame {...frame} bleed>
        <FilesTab
          projectId={project.id}
          files={files}
          reload={files.reload}
          drafts={drafts}
          onDraft={(path, text) =>
            setDrafts((current) => {
              const next = { ...current };
              if (text === undefined) delete next[path];
              else next[path] = text;
              return next;
            })
          }
        />
      </Frame>
    );
  }
  if (tab === "shell" || tab === "tcl") {
    return (
      <Frame {...frame} bleed>
        <ProjectTerminal key={tab} projectId={project.id} kind={tab} />
      </Frame>
    );
  }
  return (
    <Frame {...frame}>
      <RunBar
        project={project}
        files={files.data}
        settled={() => saving.current}
      />
      {tab === "design" ? (
        <DesignForm design={project.design} save={save} files={files} />
      ) : (
        <JobsTab projectId={project.id} />
      )}
    </Frame>
  );
}

export function ProjectSkeleton({ projectId }: { projectId?: string }) {
  const { routes, Frame } = useVivado();
  return (
    <Frame
      title={projectId ?? <Skeleton className="h-4 w-32" />}
      icon={<CircuitBoard />}
      crumbs={[{ label: "Vivado", href: routes.root }]}
      width="wide"
    >
      <Skeleton className="h-8 w-full max-w-2xl" />
      <RowsSkeleton rows={8} />
    </Frame>
  );
}

export function ProjectPage({ projectId }: { projectId: string }) {
  const { client, routes, Frame } = useVivado();
  const router = useRouter();
  const url = useUrlState();
  const tab = TABS.find((each) => each === url.get("tab")) ?? "jobs";
  const query = useVivadoQuery(projectQuery, projectId, {
    interval: (project) =>
      project &&
      (project.state === "cloning" ||
        project.lastJob?.status === "running" ||
        project.lastJob?.status === "queued")
        ? ACTIVE_MS
        : IDLE_MS,
  });
  const project = query.data;

  if (!project && query.loading) {
    return <ProjectSkeleton projectId={projectId} />;
  }

  const frame = {
    title: projectId,
    icon: <CircuitBoard />,
    crumbs: [{ label: "Vivado", href: routes.root }],
    width: "wide",
    actions: project ? (
      <ArmedButton
        compact
        label="Delete project"
        armedLabel="Delete"
        icon={<Trash2 />}
        onConfirm={async () => {
          await client.del(`projects/${encodeURIComponent(projectId)}`);
          projectsQuery.invalidate(client);
          router.push(routes.root);
        }}
      />
    ) : null,
  } satisfies Omit<FrameProps, "children">;

  if (!project) {
    return (
      <Frame {...frame}>
        <LoadFailure
          error={query.error ?? "Not found"}
          onRetry={() => void query.reload()}
        />
      </Frame>
    );
  }
  if (project.state === "cloning") {
    return (
      <Frame {...frame} meta={<Ago value={project.createdAt} />}>
        <div
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
          Cloning
          {project.git?.remote ? ` ${remoteName(project.git.remote)}` : ""}
        </div>
      </Frame>
    );
  }
  if (project.state === "failed") {
    return (
      <Frame {...frame} meta={<Ago value={project.createdAt} />}>
        <Section title="Clone failed">
          <pre
            role="alert"
            className="overflow-x-auto font-mono text-xs leading-5 whitespace-pre-wrap text-status-critical"
          >
            {project.error}
          </pre>
        </Section>
      </Frame>
    );
  }
  return (
    <ReadyProject
      key={projectId}
      project={project}
      tab={tab}
      frame={{
        ...frame,
        meta: project.git ? (
          <GitMeta project={project} git={project.git} />
        ) : null,
        tabs: {
          items: TABS.map((value) => ({
            value,
            label: TAB_LABEL[value],
            count: value === "jobs" ? project.jobCount : undefined,
          })),
          value: tab,
          onChange: (value) =>
            url.set({ tab: value === "jobs" ? null : value, compare: null }),
        },
      }}
    />
  );
}
