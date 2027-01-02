"use client";

import { formatBytes, formatDateTime } from "@repo/cloud-ui/format";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  Facts,
  LABEL_CLASS,
  LoadFailure,
} from "@repo/console/page";
import { useNow } from "@repo/console/use-now";
import { useUrlState } from "@repo/console/use-url-state";
import { type HostJob, isHostJobActive } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ArmedButton } from "@repo/vivado-ui/armed-button";
import { useAction, WARNING_TEXT } from "@repo/vivado-ui/marks";
import { CopyPlus, Hand, Pause, Play, RotateCw, Trash2, X } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import {
  JobSettings,
  LabelEdit,
  LimitEdit,
} from "@/components/jobs/job-limits";
import { JobLog } from "@/components/jobs/job-log";
import { JobDot, JobProgress, JobStatusText } from "@/components/jobs/marks";
import { RecordPage } from "@/components/jobs/record";
import { WorkspaceFiles } from "@/components/jobs/workspace-files";
import { Ago, fillTone, MetaList, Meter, TONE_TEXT } from "@/components/marks";
import { hostJobs, jobRoutes } from "@/lib/host-jobs";
import {
  etaParts,
  formatCores,
  formatProgressCount,
  formatSpan,
  jobCores,
  jobElapsedMs,
  jobTitle,
  memoryPercent,
  waitReason,
} from "@/lib/job-format";
import {
  ALL,
  invalidateJobs,
  jobQuery,
  jobsOverviewQuery,
} from "@/lib/queries";
import { useLiveQuery, useQuery } from "@/lib/query";
import { ACTIVE_MS, IDLE_MS } from "@/lib/use-job-pages";

const JobTerminal = dynamic(() => import("@/components/jobs/job-terminal"), {
  ssr: false,
});

const TABS = ["log", "files", "details"] as const;

function Actions({ job }: { job: HostJob }) {
  const router = useRouter();
  const { pending, run } = useAction();
  const apply = async (write: Promise<HostJob>) => {
    jobQuery.prime(job.id, await write);
    invalidateJobs();
  };
  const running = job.status === "running";
  const pauseLabel = job.paused ? "Resume" : "Pause";
  return (
    <>
      {running ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() =>
              void run(() =>
                apply(hostJobs.signal(job.id, job.paused ? "resume" : "pause")),
              )
            }
          >
            {job.paused ? <Play /> : <Pause />}
            {pauseLabel}
          </Button>
          <ArmedButton
            label="Interrupt"
            armedLabel="Interrupt now"
            icon={<Hand />}
            onConfirm={() => apply(hostJobs.signal(job.id, "interrupt"))}
          />
        </>
      ) : null}
      {isHostJobActive(job.status) ? (
        <ArmedButton
          label="Cancel"
          armedLabel="Cancel job"
          icon={<X />}
          onConfirm={() => apply(hostJobs.cancel(job.id))}
        />
      ) : (
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() =>
            void run(async () => {
              const next = await hostJobs.retry(job.id);
              invalidateJobs();
              router.push(jobRoutes.job(next.id));
            })
          }
        >
          <RotateCw />
          Retry
        </Button>
      )}
      <Button asChild variant="ghost" size="sm">
        <Link href={jobRoutes.new({ from: job.id })}>
          <CopyPlus />
          Edit as new
        </Link>
      </Button>
      {isHostJobActive(job.status) ? null : (
        <ArmedButton
          compact
          label="Delete job"
          armedLabel="Delete"
          icon={<Trash2 />}
          onConfirm={async () => {
            await hostJobs.remove(job.id);
            invalidateJobs();
            router.push(jobRoutes.root);
          }}
        />
      )}
    </>
  );
}

function Reading({
  label,
  value,
  children,
}: {
  label: string;
  value: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className={LABEL_CLASS}>{label}</dt>
      <dd className="mt-1 font-calistoga text-2xl leading-none tabular-nums text-accent-strong">
        {value}
      </dd>
      {children ? (
        <dd className="mt-1 flex min-h-7 flex-wrap items-center gap-x-2 text-xs tabular-nums text-muted-foreground">
          {children}
        </dd>
      ) : null}
    </div>
  );
}

function Readings({ job, now }: { job: HostJob; now: number }) {
  const active = isHostJobActive(job.status);
  const eta = active ? etaParts(job.progress?.etaAt, now) : null;
  const cores = jobCores(job, now);
  const memory = job.usage
    ? job.status === "running"
      ? job.usage.memoryBytes
      : job.usage.memoryPeakBytes
    : null;
  const percent = memory === null ? null : memoryPercent(memory, job.memoryGb);
  const tone = fillTone(percent);
  return (
    <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:flex sm:flex-wrap sm:gap-x-12">
      <Reading label="Elapsed" value={formatSpan(jobElapsedMs(job, now))}>
        of <LimitEdit job={job} field="timeoutMinutes" />
      </Reading>
      {eta ? (
        <Reading label="Left" value={eta.left}>
          {eta.at}
        </Reading>
      ) : null}
      <Reading
        label={job.status === "running" ? "CPU" : "Average CPU"}
        value={formatCores(cores)}
      >
        of <LimitEdit job={job} field="cpus" />
        <Meter
          percent={cores === null ? 0 : (cores / job.cpus) * 100}
          tone="good"
          label="CPU"
          className="w-16"
        />
      </Reading>
      <Reading
        label={job.status === "running" ? "Memory" : "Peak memory"}
        value={
          <span className={cn(tone === "critical" && TONE_TEXT.critical)}>
            {memory === null ? "—" : formatBytes(memory)}
          </span>
        }
      >
        of <LimitEdit job={job} field="memoryGb" />
        <Meter
          percent={percent}
          tone={tone === "muted" ? "good" : tone}
          label="Memory"
          className="w-16"
        />
        {job.status === "running" && job.usage ? (
          <span>peak {formatBytes(job.usage.memoryPeakBytes)}</span>
        ) : null}
      </Reading>
    </dl>
  );
}

function Details({ job, now }: { job: HostJob; now: number }) {
  return (
    <>
      <ConsoleSection
        label="Command"
        actions={<CopyButton value={job.command} label="Copy command" />}
      >
        <pre className="max-h-[32rem] overflow-auto font-mono text-xs leading-5 whitespace-pre-wrap break-words text-accent-strong">
          {job.command}
        </pre>
      </ConsoleSection>
      <div className="grid gap-10 lg:grid-cols-2 lg:gap-16">
        <ConsoleSection label="Settings">
          <JobSettings job={job} />
        </ConsoleSection>
        <ConsoleSection label="Run">
          <Facts
            items={[
              { label: "Created", value: formatDateTime(job.createdAt) },
              { label: "Started", value: formatDateTime(job.startedAt) },
              { label: "Finished", value: formatDateTime(job.finishedAt) },
              { label: "Exit code", value: job.exitCode ?? "—" },
              { label: "Attempts", value: job.attempts },
              {
                label: "CPU time",
                value: job.usage
                  ? formatSpan(job.usage.cpuSeconds * 1_000)
                  : "—",
              },
              {
                label: "Average CPU",
                value: formatCores(
                  job.usage && jobElapsedMs(job, now)
                    ? jobCores({ ...job, status: "succeeded" }, now)
                    : null,
                ),
              },
              {
                label: "Peak memory",
                value: job.usage ? formatBytes(job.usage.memoryPeakBytes) : "—",
              },
              { label: "Interactive", value: job.interactive ? "Yes" : "No" },
              {
                label: "Id",
                value: (
                  <span className="flex items-center gap-1 font-mono text-xs">
                    <span className="truncate">{job.id}</span>
                    <CopyButton value={job.id} label="Copy id" />
                  </span>
                ),
              },
            ]}
          />
        </ConsoleSection>
      </div>
    </>
  );
}

function Heading({ job, now }: { job: HostJob; now: number }) {
  const overview = useQuery(
    jobsOverviewQuery,
    job.status === "queued" ? ALL : null,
    { intervalMs: IDLE_MS },
  );
  const reason = waitReason(job, overview.data?.paused ?? false);
  const title = jobTitle(job);
  return (
    <>
      <ConsoleTitle
        crumbs={[
          { href: jobRoutes.root, label: "Jobs" },
          {
            href: jobRoutes.workspace(job.workspaceId),
            label: job.workspaceId,
            mono: true,
          },
        ]}
        title={
          <LabelEdit
            job={job}
            className="-my-1 text-[length:inherit] leading-tight whitespace-normal"
          >
            <span className="line-clamp-2">{title}</span>
          </LabelEdit>
        }
        actions={
          <div className="hidden items-center gap-0.5 md:flex">
            <Actions job={job} />
          </div>
        }
        meta={
          <MetaList
            items={[
              <span key="status" className="flex items-center gap-2">
                <JobDot job={job} />
                <JobStatusText job={job} />
              </span>,
              job.position === null ? null : (
                <span key="position">#{job.position}</span>
              ),
              reason ? (
                <span key="reason" className={WARNING_TEXT}>
                  {reason}
                </span>
              ) : null,
              job.status === "queued" ? (
                <span key="asks">
                  {job.cpus} CPU, {job.memoryGb} GB
                </span>
              ) : null,
              <Ago key="age" value={job.createdAt} suffix />,
              job.attempts > 1 ? (
                <span key="attempts">attempt {job.attempts}</span>
              ) : null,
              job.retryOf ? (
                <Link
                  key="retry"
                  href={jobRoutes.job(job.retryOf)}
                  className="underline-offset-4 hover:text-accent-strong hover:underline"
                >
                  retry of {job.retryOf.slice(0, 7)}
                </Link>
              ) : null,
            ]}
          />
        }
      />
      <div className="-mx-2 -my-2 flex flex-wrap items-center md:hidden">
        <Actions job={job} />
      </div>
      {job.error ? (
        <p
          role="alert"
          className={cn(
            "text-[13px] break-words whitespace-pre-wrap",
            job.status === "failed" ? "text-status-critical" : WARNING_TEXT,
          )}
        >
          {job.error}
        </p>
      ) : null}
      {job.progress ? (
        <div className="flex flex-col gap-1">
          <JobProgress job={job} label="Progress" />
          <span className="truncate text-xs tabular-nums text-muted-foreground">
            {formatProgressCount(job.progress)}
            {job.progress.label ? ` ${job.progress.label}` : ""}
          </span>
        </div>
      ) : null}
      {job.status === "queued" ? null : <Readings job={job} now={now} />}
    </>
  );
}

export default function JobPage() {
  const { id } = useParams<{ id: string }>();
  const url = useUrlState();
  const query = useLiveQuery(jobQuery, id, (job) =>
    job && isHostJobActive(job.status) ? ACTIVE_MS : IDLE_MS,
  );
  const job = query.data;
  const now = useNow(1_000, job?.status === "running");

  if (!job) {
    return (
      <ConsolePage>
        <ConsoleTitle
          crumbs={[{ href: jobRoutes.root, label: "Jobs" }]}
          title={
            query.loading ? <Skeleton className="h-9 w-64" /> : id.slice(0, 8)
          }
        />
        {query.loading ? (
          <Skeleton className="h-80 w-full" />
        ) : (
          <LoadFailure
            error={query.error}
            onRetry={() => void query.reload()}
          />
        )}
      </ConsolePage>
    );
  }

  const tab = TABS.find((each) => each === url.get("tab")) ?? "log";
  return (
    <RecordPage
      heading={<Heading job={job} now={now} />}
      fill={tab !== "details"}
      tabs={{
        value: tab,
        onChange: (value) => url.set({ tab: value === "log" ? null : value }),
        items: [
          { value: "log", label: job.interactive ? "Terminal" : "Log" },
          { value: "files", label: "Files" },
          { value: "details", label: "Details" },
        ],
      }}
    >
      {tab === "details" ? (
        <Details job={job} now={now} />
      ) : tab === "files" ? (
        <WorkspaceFiles
          workspaceId={job.workspaceId}
          live={job.status === "running"}
        />
      ) : job.interactive ? (
        <JobTerminal
          key={job.id}
          jobId={job.id}
          running={job.status === "running"}
          label={jobTitle(job)}
        />
      ) : (
        <JobLog key={job.id} job={job} />
      )}
    </RecordPage>
  );
}
