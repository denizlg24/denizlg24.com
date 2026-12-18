"use client";

import { useNow } from "@repo/console/use-now";
import type { TaskRunStatus } from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import { Fragment, type ReactNode } from "react";
import type { ContainerCondition } from "@/lib/containers";
import type { CheckStatus } from "@/lib/health";

export type Tone = "good" | "warning" | "critical" | "info" | "muted";

export const TONE_TEXT: Record<Tone, string> = {
  good: "text-status-good",
  warning: "text-status-warning",
  critical: "text-status-critical",
  info: "text-status-info",
  muted: "text-muted-foreground",
};

export const TONE_FILL: Record<Tone, string> = {
  good: "bg-status-good",
  warning: "bg-status-warning",
  critical: "bg-status-critical",
  info: "bg-status-info",
  muted: "bg-muted-foreground/35",
};

export const CHECK_TONE: Record<CheckStatus, Tone> = {
  ok: "good",
  slow: "warning",
  degraded: "warning",
  down: "critical",
  unknown: "muted",
};

export const RUN_TONE: Record<TaskRunStatus, Tone> = {
  completed: "good",
  running: "info",
  pending: "info",
  failed: "critical",
};

export const CONDITION_TONE: Record<ContainerCondition, Tone> = {
  running: "good",
  starting: "info",
  unhealthy: "warning",
  down: "muted",
};

export function Dot({
  tone,
  pulse = false,
  className,
}: {
  tone: Tone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn("relative flex size-2 shrink-0", className)}
    >
      {pulse ? (
        <span
          className={cn(
            "absolute inset-0 animate-ping rounded-full opacity-60 motion-reduce:hidden",
            TONE_FILL[tone],
          )}
        />
      ) : null}
      <span className={cn("relative size-2 rounded-full", TONE_FILL[tone])} />
    </span>
  );
}

/** How full something is, as a tone: amber from `warn`, red from `critical`. */
export function fillTone(
  percent: number | null | undefined,
  warn = 80,
  critical = 92,
): Tone {
  if (percent === null || percent === undefined) return "muted";
  if (percent >= critical) return "critical";
  if (percent >= warn) return "warning";
  return "good";
}

/** A hairline meter. Green stays quiet: only amber and red take colour. */
export function Meter({
  percent,
  tone,
  className,
  label,
}: {
  percent: number | null | undefined;
  tone?: Tone;
  className?: string;
  label?: string;
}) {
  const value = Math.max(0, Math.min(100, percent ?? 0));
  const resolved = tone ?? fillTone(percent);
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      className={cn("relative block h-[3px] w-full bg-border/70", className)}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-0 transition-[width] duration-500 ease-out motion-reduce:transition-none",
          resolved === "good" ? "bg-accent-strong/70" : TONE_FILL[resolved],
        )}
        style={{ width: `${value}%` }}
      />
    </span>
  );
}

function relative(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  if (seconds < 5) return "now";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** A relative time that keeps itself current. */
export function Ago({
  value,
  suffix = false,
  className,
}: {
  value: string | null | undefined;
  suffix?: boolean;
  className?: string;
}) {
  const now = useNow(5_000, Boolean(value));
  if (!value) return <span className={className}>—</span>;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return <span className={className}>—</span>;
  const text = relative(Math.max(0, now - at));
  return (
    <time
      dateTime={value}
      title={new Date(at).toLocaleString()}
      className={cn("tabular-nums", className)}
    >
      {text}
      {suffix && text !== "now" ? " ago" : ""}
    </time>
  );
}

export function formatUptime(bootedAt: string | null, now: number): string {
  if (!bootedAt) return "—";
  const seconds = Math.max(0, (now - Date.parse(bootedAt)) / 1_000);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  if (days > 0) return `${days}d ${hours}h`;
  const minutes = Math.floor((seconds % 3_600) / 60);
  return `${hours}h ${minutes}m`;
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1) return "<1 ms";
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  return `${(ms / 1_000).toFixed(1)} s`;
}

export function formatRate(bytesPerSecond: number | null | undefined): string {
  if (bytesPerSecond === null || bytesPerSecond === undefined) return "—";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  let value = bytesPerSecond;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return new Intl.NumberFormat(undefined, {
    notation: value >= 100_000 ? "compact" : "standard",
    maximumFractionDigits: 1,
  }).format(value);
}

/** Meta items separated by middots; null items are dropped, never leaving a stray dot. */
export function MetaList({ items }: { items: readonly ReactNode[] }) {
  const present = items.filter(
    (item) => item !== null && item !== undefined && item !== false,
  );
  return (
    <>
      {present.map((item, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <span aria-hidden className="text-border">
              ·
            </span>
          ) : null}
          {item}
        </Fragment>
      ))}
    </>
  );
}
