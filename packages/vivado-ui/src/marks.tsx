"use client";

import type { VivadoJobStatus } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { formatAgo, formatSlack } from "./format";
import { STATUS_LABEL } from "./jobs";
import { errorMessage } from "./query";

export const LABEL_CLASS =
  "text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground";

/** Amber and coral are unreadable as text on the light page as they are. */
export const WARNING_TEXT =
  "text-[color-mix(in_oklab,var(--status-warning)_55%,black)] dark:text-status-warning";
export const SERIOUS_TEXT =
  "text-[color-mix(in_oklab,var(--status-serious)_65%,black)] dark:text-status-serious";

/** The covering link of a row; controls sit above it with `ROW_CONTROL`. */
export const ROW_LINK =
  "min-w-0 truncate text-[13px] font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none";
export const ROW_CONTROL = "relative z-10";
export const ROW =
  "relative -mx-2 px-2 transition-colors hover:bg-surface/60 has-[a:focus-visible]:bg-surface";

const STATUS_FILL: Record<VivadoJobStatus, string> = {
  queued: "bg-muted-foreground/40",
  running: "bg-status-info animate-pulse motion-reduce:animate-none",
  succeeded: "bg-status-good",
  failed: "bg-status-critical",
  cancelled: "bg-muted-foreground/40",
  interrupted: "bg-status-warning",
};

export function StatusMark({
  status,
  label = false,
  className,
}: {
  status: VivadoJobStatus;
  /** Also print the name beside the dot. */
  label?: boolean;
  className?: string;
}) {
  const dot = cn(
    "inline-block size-2 shrink-0 rounded-full",
    STATUS_FILL[status],
  );
  if (!label) {
    return (
      <span
        role="img"
        aria-label={STATUS_LABEL[status]}
        title={STATUS_LABEL[status]}
        className={cn(dot, className)}
      />
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <span aria-hidden className={dot} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function slackClass(ns: number | null): string {
  if (ns === null) return "text-muted-foreground";
  return ns < 0 ? "text-status-critical" : "text-status-good";
}

export function Slack({
  ns,
  className,
}: {
  ns: number | null;
  className?: string;
}) {
  return (
    <span className={cn("tabular-nums", slackClass(ns), className)}>
      {formatSlack(ns)}
    </span>
  );
}

/** A clock for relative times; ticks only while `enabled`. */
export function useNow(intervalMs = 30_000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, enabled]);
  return now;
}

export function Ago({
  value,
  className,
}: {
  value: string;
  className?: string;
}) {
  const now = useNow();
  return (
    <time
      dateTime={value}
      title={new Date(value).toLocaleString()}
      className={cn("tabular-nums", className)}
    >
      {formatAgo(value, now)}
    </time>
  );
}

export function EmptyLine({
  label,
  action,
}: {
  label: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-14 items-center gap-3 text-[13px] text-muted-foreground">
      <span className="flex-1">{label}</span>
      {action}
    </div>
  );
}

export function LoadFailure({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex min-h-14 items-center gap-3 text-[13px] text-status-critical"
    >
      <span className="min-w-0 break-words">{error}</span>
      <Button variant="ghost" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

export function RowsSkeleton({
  rows = 4,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col", className)} aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="flex h-11 items-center gap-3 border-b border-border/60 last:border-0"
        >
          <Skeleton className="size-2 rounded-full" />
          <Skeleton className="h-3.5 w-1/3" />
          <span className="flex-1" />
          <Skeleton className="h-3 w-14" />
          <Skeleton className="hidden h-3 w-24 sm:block" />
          <Skeleton className="h-3 w-8" />
        </div>
      ))}
    </div>
  );
}

/** Runs one write at a time and reports what went wrong. */
export function useAction() {
  const [pending, setPending] = useState(false);
  const run = useCallback(async (action: () => Promise<void>) => {
    setPending(true);
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }, []);
  return { pending, run };
}
