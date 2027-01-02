"use client";

import type { HostJob, HostJobStatus } from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import { WARNING_TEXT } from "@repo/vivado-ui/marks";
import { Dot, Meter, type Tone } from "@/components/marks";
import {
  formatProgressPercent,
  outcomeLabel,
  progressRatio,
  STATUS_LABEL,
} from "@/lib/job-format";

export const JOB_TONE: Record<HostJobStatus, Tone> = {
  queued: "muted",
  running: "info",
  succeeded: "good",
  failed: "critical",
  cancelled: "muted",
  interrupted: "warning",
};

export function JobDot({
  job,
  className,
}: {
  job: Pick<HostJob, "status" | "paused">;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex shrink-0", className)}>
      <Dot
        tone={job.paused ? "warning" : JOB_TONE[job.status]}
        pulse={job.status === "running" && !job.paused}
      />
      <span className="sr-only">
        {job.paused ? "Paused" : STATUS_LABEL[job.status]}
      </span>
    </span>
  );
}

export function JobStatusText({
  job,
  className,
}: {
  job: Pick<HostJob, "status" | "paused" | "exitCode">;
  className?: string;
}) {
  return (
    <span
      className={cn(
        job.status === "failed" && "text-status-critical",
        (job.status === "interrupted" || job.paused) && WARNING_TEXT,
        className,
      )}
    >
      {job.paused ? "Paused" : outcomeLabel(job)}
    </span>
  );
}

export function JobProgress({
  job,
  label,
  className,
}: {
  job: Pick<HostJob, "status" | "paused" | "progress">;
  label: string;
  className?: string;
}) {
  const ratio = progressRatio(job.progress);
  if (ratio === null) return null;
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <Meter
        percent={ratio * 100}
        tone={job.status === "running" && !job.paused ? "info" : "muted"}
        label={label}
      />
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-accent-strong">
        {formatProgressPercent(ratio)}
      </span>
    </span>
  );
}
