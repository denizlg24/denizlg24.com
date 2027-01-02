"use client";

import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  LoadFailure,
} from "@repo/console/page";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { Textarea } from "@repo/ui/textarea";
import { useAction } from "@repo/vivado-ui/marks";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { TextField } from "@/components/jobs/fields";
import { WorkspaceCreate } from "@/components/jobs/workspace-create";
import { WorkspacePicker } from "@/components/jobs/workspace-picker";
import { hostJobs, jobRoutes } from "@/lib/host-jobs";
import {
  checkDraft,
  type DraftIssues,
  draftFromJob,
  emptyDraft,
  type JobDraft,
} from "@/lib/job-draft";
import { jobTitle } from "@/lib/job-format";
import {
  ALL,
  invalidateJobs,
  jobQuery,
  jobsOverviewQuery,
  LIVE_MS,
  workspacesQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

const CRUMBS = [{ href: jobRoutes.root, label: "Jobs" }];

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-8 items-center gap-2.5">
      <Switch id={id} size="sm" checked={checked} onCheckedChange={onChange} />
      <label htmlFor={id} className="text-[13px] text-accent-strong">
        {label}
      </label>
    </div>
  );
}

function JobForm({ initial, from }: { initial: JobDraft; from?: string }) {
  const router = useRouter();
  const ids = { workspace: useId(), command: useId() };
  const overview = useQuery(jobsOverviewQuery, ALL, { intervalMs: LIVE_MS });
  const workspaces = useQuery(workspacesQuery, ALL);
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState<ReadonlySet<keyof JobDraft>>(
    new Set(),
  );
  const [creating, setCreating] = useState<string | null>(null);
  const { pending, run } = useAction();

  const known = workspaces.data?.workspaces;
  const pool = overview.data
    ? {
        cpus: overview.data.cpus.total,
        memoryGb: overview.data.memoryGb.total,
      }
    : null;
  const checked = checkDraft(draft, pool);
  const deleted =
    known !== undefined &&
    draft.workspaceId !== "" &&
    !known.some((workspace) => workspace.id === draft.workspaceId);
  const issues: DraftIssues = {
    ...("issues" in checked ? checked.issues : {}),
    ...(deleted ? { workspaceId: "Deleted" } : {}),
  };
  const ready = "input" in checked && !deleted;
  const shown = (field: keyof JobDraft) =>
    issues[field] === "Required" && !touched.has(field)
      ? undefined
      : issues[field];
  const set = <K extends keyof JobDraft>(field: K, value: JobDraft[K]) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setTouched((current) => new Set(current).add(field));
  };
  const text = (
    field: {
      [K in keyof JobDraft]: JobDraft[K] extends string ? K : never;
    }[keyof JobDraft],
  ) => ({
    value: draft[field],
    issue: shown(field),
    onChange: (value: string) => set(field, value),
  });

  const submit = () => {
    if (!("input" in checked) || !ready || pending) return;
    const { input } = checked;
    void run(async () => {
      const job = await hostJobs.create(input);
      jobQuery.prime(job.id, job);
      invalidateJobs();
      router.push(jobRoutes.job(job.id));
    });
  };

  return (
    <form
      className="flex flex-col gap-10"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          submit();
        }
      }}
    >
      <ConsoleSection label="Command">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label
              htmlFor={ids.workspace}
              className="text-xs text-muted-foreground"
            >
              Workspace
            </label>
            <WorkspacePicker
              id={ids.workspace}
              value={draft.workspaceId}
              workspaces={known ?? []}
              invalid={shown("workspaceId") !== undefined}
              onChange={(id) => {
                setCreating(null);
                set("workspaceId", id);
              }}
              onCreate={setCreating}
            />
            {shown("workspaceId") ? (
              <p role="alert" className="text-xs text-status-critical">
                {shown("workspaceId")}
              </p>
            ) : null}
          </div>
          <TextField label="Label" {...text("label")} />
        </div>
        {creating !== null ? (
          <WorkspaceCreate
            key={creating}
            initialId={creating}
            taken={(known ?? []).map((workspace) => workspace.id)}
            onCancel={() => setCreating(null)}
            onCreated={({ workspace }) => {
              if (workspaces.data) {
                workspacesQuery.prime(ALL, {
                  workspaces: [...workspaces.data.workspaces, workspace],
                });
              }
              setCreating(null);
              set("workspaceId", workspace.id);
            }}
          />
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={ids.command} className="sr-only">
            Command
          </label>
          <Textarea
            id={ids.command}
            value={draft.command}
            aria-invalid={shown("command") ? true : undefined}
            placeholder="python -u train.py"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            onChange={(event) => set("command", event.target.value)}
            className="max-h-[60vh] min-h-40 font-mono text-accent-strong md:text-[13px] md:leading-5"
          />
          {shown("command") ? (
            <p role="alert" className="text-xs text-status-critical">
              {shown("command")}
            </p>
          ) : null}
        </div>
      </ConsoleSection>

      <ConsoleSection label="Limits">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <TextField
            label="CPUs"
            inputMode="numeric"
            hint={
              overview.data
                ? `${overview.data.cpus.total - overview.data.cpus.reserved} of ${overview.data.cpus.total} free`
                : null
            }
            {...text("cpus")}
          />
          <TextField
            label="Memory"
            unit="GB"
            inputMode="numeric"
            hint={
              overview.data
                ? `${overview.data.memoryGb.total - overview.data.memoryGb.reserved} of ${overview.data.memoryGb.total} free`
                : null
            }
            {...text("memoryGb")}
          />
          <TextField label="Weight" inputMode="numeric" {...text("weight")} />
          <TextField label="Timeout" {...text("timeout")} />
        </div>
        <div className="flex flex-wrap gap-x-8 gap-y-1">
          <Toggle
            label="Interactive"
            checked={draft.interactive}
            onChange={(value) => set("interactive", value)}
          />
          <Toggle
            label="Resume after reboot"
            checked={draft.resume}
            onChange={(value) => set("resume", value)}
          />
          <Toggle
            label="Front of the queue"
            checked={draft.front}
            onChange={(value) => set("front", value)}
          />
        </div>
      </ConsoleSection>

      <ConsoleSection label="Progress">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
          <TextField
            label="Line"
            mono
            placeholder="step {done}/{total}"
            {...text("template")}
          />
          <TextField label="Total" inputMode="decimal" {...text("total")} />
        </div>
      </ConsoleSection>

      <div className="flex items-center gap-2 border-t pt-5">
        <Button type="submit" disabled={!ready || pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Start job
          <Kbd className="hidden bg-transparent text-current sm:inline-flex">
            ⌘↵
          </Kbd>
        </Button>
        <Button asChild variant="ghost">
          <Link href={from ? jobRoutes.job(from) : jobRoutes.root}>Cancel</Link>
        </Button>
      </div>
    </form>
  );
}

export default function NewJobPage() {
  const url = useUrlState();
  const from = url.get("from");
  const source = useQuery(jobQuery, from || null);
  return (
    <ConsolePage width="narrow">
      <ConsoleTitle
        title="New job"
        crumbs={CRUMBS}
        meta={
          source.data ? (
            <Link
              href={jobRoutes.job(source.data.id)}
              className="truncate hover:text-accent-strong"
            >
              from {jobTitle(source.data)}
            </Link>
          ) : null
        }
      />
      {!from ? (
        <JobForm
          key={url.get("workspace")}
          initial={emptyDraft(url.get("workspace"))}
        />
      ) : source.data ? (
        <JobForm key={from} initial={draftFromJob(source.data)} from={from} />
      ) : source.loading ? (
        <div className="flex flex-col gap-4" aria-hidden>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : (
        <LoadFailure
          error={source.error}
          onRetry={() => void source.reload()}
        />
      )}
    </ConsolePage>
  );
}
