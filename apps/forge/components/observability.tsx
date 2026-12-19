"use client";

import { cn } from "@repo/ui/utils";
import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import type { LabelSet } from "@/lib/observability";
import type { QueryState } from "@/lib/query";

/** The API answers 503 only when an upstream's URL variable is unset. */
export function isNotConfigured(state: Pick<QueryState<unknown>, "status">) {
  return state.status === 503;
}

/** What a page shows while its upstream is not configured: the variable, nothing else. */
export function NotConfigured({
  service,
  message,
}: {
  service: string;
  message: string | null;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-y border-dashed border-border/70 py-6 text-[13px]"
    >
      <span className="text-accent-strong">{service} not configured</span>
      <span className="font-mono text-xs text-muted-foreground">
        {message ?? "not set"}
      </span>
    </div>
  );
}

/** `name=value` pairs as quiet mono chips; `omit` drops what the row already shows. */
export function LabelChips({
  labels,
  omit = [],
  className,
  onSelect,
}: {
  labels: LabelSet;
  omit?: readonly string[];
  className?: string;
  onSelect?: (name: string, value: string) => void;
}) {
  const entries = Object.entries(labels)
    .filter(([name]) => !omit.includes(name))
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return null;
  return (
    <span className={cn("flex min-w-0 flex-wrap gap-1", className)}>
      {entries.map(([name, value]) => {
        const body = (
          <>
            <span className="text-muted-foreground">{name}=</span>
            <span className="text-accent-strong">{value}</span>
          </>
        );
        const chip =
          "inline-flex max-w-full min-w-0 items-center truncate rounded-sm bg-surface/70 px-1.5 font-mono text-[11px] leading-5 dark:bg-surface";
        return onSelect ? (
          <button
            key={name}
            type="button"
            title={`${name}="${value}"`}
            onClick={() => onSelect(name, value)}
            className={cn(chip, "transition-colors hover:bg-muted/60")}
          >
            {body}
          </button>
        ) : (
          <span key={name} title={`${name}="${value}"`} className={chip}>
            {body}
          </span>
        );
      })}
    </span>
  );
}

/** A segmented switch like RangePicker's, over any short options. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex items-center rounded-md bg-surface/70 p-0.5 dark:bg-surface"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "h-6 rounded px-2 font-mono text-[11px] tabular-nums transition-colors",
              active
                ? "bg-background text-accent-strong shadow-xs dark:bg-background/60"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function GrafanaLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
    >
      Grafana
      <ArrowUpRight className="size-3.5" />
    </a>
  );
}
