import type { TraceStatus } from "@repo/llm-core/contract";
import { cn } from "@repo/ui/utils";
import {
  isLive,
  RUN_FILL,
  RUN_LABEL,
  type RunStatus,
  STATUS_FILL,
  STATUS_LABEL,
  STATUS_TEXT,
} from "@/lib/labels";

export function Dot({
  fill,
  pulse = false,
  label,
}: {
  fill: string;
  pulse?: boolean;
  /** Left out when the state is written beside it. */
  label?: string;
}) {
  return (
    <span className="inline-flex shrink-0 items-center" title={label}>
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          fill,
          pulse && "animate-pulse motion-reduce:animate-none",
        )}
      />
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}

export function StatusDot({ status }: { status: TraceStatus }) {
  return (
    <Dot
      fill={STATUS_FILL[status]}
      pulse={status === "running"}
      label={STATUS_LABEL[status]}
    />
  );
}

export function StatusLine({
  status,
  detail,
}: {
  status: TraceStatus;
  detail?: string | null;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Dot fill={STATUS_FILL[status]} pulse={status === "running"} />
      <span className={cn("truncate", STATUS_TEXT[status])}>
        {detail ?? STATUS_LABEL[status]}
      </span>
    </span>
  );
}

export function RunStatusLine({ status }: { status: RunStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Dot fill={RUN_FILL[status]} pulse={isLive(status)} />
      <span
        className={
          status === "failed" ? "text-status-critical" : "text-accent-strong"
        }
      >
        {RUN_LABEL[status]}
      </span>
    </span>
  );
}
