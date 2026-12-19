"use client";

import { formatDateTime } from "@repo/cloud-ui/format";
import { LABEL_CLASS } from "@repo/console/page";
import { useNow } from "@repo/console/use-now";
import { CopyButton } from "@repo/ui/copy-button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import type { ReactNode } from "react";
import { shortAge } from "@/lib/format";

/**
 * A compact age (`3d`) with the exact time on hover; `—` when absent. A past
 * event stamped slightly ahead of this clock reads "now"; `future` is for
 * deadlines (expiry), which may read "in 3d".
 */
export function Age({
  value,
  className,
  empty = "—",
  future = false,
}: {
  value: string | null;
  className?: string;
  empty?: ReactNode;
  future?: boolean;
}) {
  const now = useNow();
  if (!value) return <span className={className}>{empty}</span>;
  return (
    <time
      dateTime={value}
      title={formatDateTime(value)}
      className={cn("tabular-nums", className)}
    >
      {future || Date.parse(value) <= now ? shortAge(value, now) : "now"}
    </time>
  );
}

/**
 * An app's logo, or its initial on a tile the same size, as the sign-in
 * screens draw it.
 */
export function AppLogo({
  name,
  logoUrl,
  size = "sm",
}: {
  name: string;
  logoUrl: string | null;
  size?: "xs" | "sm" | "md";
}) {
  const box =
    size === "md"
      ? "size-8 text-sm"
      : size === "sm"
        ? "size-5 text-[11px]"
        : "size-4 text-[10px]";
  const px = size === "md" ? 32 : size === "sm" ? 20 : 16;
  if (logoUrl) {
    return (
      // Existing apps may still use an external logo.
      <img
        src={logoUrl}
        alt=""
        width={px}
        height={px}
        referrerPolicy="no-referrer"
        className={cn("shrink-0 rounded-[4px] object-cover", box)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-[4px] bg-muted font-semibold text-accent-strong",
        box,
      )}
    >
      {name.slice(0, 1).toUpperCase() || "?"}
    </span>
  );
}

/** A state dot: good, warning, critical or quiet. */
export function Dot({
  tone,
  label,
}: {
  tone: "good" | "warning" | "critical" | "muted";
  label?: string;
}) {
  const className = cn(
    "inline-block size-1.5 shrink-0 rounded-full",
    tone === "good" && "bg-status-good",
    tone === "warning" && "bg-status-warning",
    tone === "critical" && "bg-status-critical",
    tone === "muted" && "bg-border",
  );
  return label ? (
    <span role="img" aria-label={label} className={className} />
  ) : (
    <span aria-hidden="true" className={className} />
  );
}

/** A mono value with a copy button. */
export function CopyValue({
  value,
  label,
  className,
}: {
  value: string;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn("inline-flex max-w-full items-center gap-1", className)}
    >
      <code className="min-w-0 truncate font-mono text-xs text-accent-strong">
        {value}
      </code>
      <CopyButton value={value} label={label} />
    </span>
  );
}

/** A form field: label, control, and a message line that never shifts the form. */
export function Field({
  label,
  htmlFor,
  error,
  hint,
  reserve = false,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  error?: string | null;
  hint?: ReactNode;
  reserve?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const message = error ?? hint;
  const Label = htmlFor ? "label" : "span";
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Label
        htmlFor={htmlFor}
        className="text-xs font-medium text-muted-foreground"
      >
        {label}
      </Label>
      {children}
      {message || reserve ? (
        <p
          id={htmlFor ? `${htmlFor}-message` : undefined}
          role={error ? "alert" : undefined}
          className={cn(
            "min-h-4 text-xs",
            error ? "text-status-critical" : "text-muted-foreground",
          )}
        >
          {message ?? ""}
        </p>
      ) : null}
    </div>
  );
}

/** The header row and placeholder rows of a console table. */
export function TableSkeleton({
  row,
  columns,
  rows = 8,
}: {
  row: string;
  /** Classes per secondary cell, e.g. `"hidden md:block w-16"`. */
  columns: readonly string[];
  rows?: number;
}) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className="flex flex-col"
    >
      <div className={cn(row, "h-8 border-b")}>
        <Skeleton className="h-2.5 w-12" />
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={cn(row, "h-9 border-b border-border/60")}>
          <Skeleton
            className="h-3.5"
            style={{ width: `${30 + ((index * 19) % 45)}%` }}
          />
          {columns.map((column, cell) => (
            <Skeleton key={cell} className={cn("h-3", column)} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** A title and meta row placeholder for record pages. */
export function TitleSkeleton({ tabs = false }: { tabs?: boolean }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className="flex flex-col gap-3"
    >
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-9 w-64 max-w-full" />
      <Skeleton className="h-3 w-80 max-w-full" />
      {tabs ? (
        <div className="mt-3 flex h-10 items-center gap-5 border-b">
          {[56, 48, 40, 52, 60].map((width) => (
            <Skeleton key={width} className="h-3" style={{ width }} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function FactsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col">
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="grid grid-cols-[10rem_minmax(0,1fr)] gap-x-8 border-b border-border/60 py-3"
        >
          <Skeleton className="h-3 w-20" />
          <Skeleton
            className="h-3"
            style={{ width: `${25 + ((index * 23) % 50)}%` }}
          />
        </div>
      ))}
    </div>
  );
}

/** "Show N more" under a paged list. */
export function ShowMore({
  remaining,
  step,
  onMore,
  pending = false,
  label,
}: {
  remaining: number | null;
  step: number;
  onMore: () => void;
  pending?: boolean;
  label?: string;
}) {
  return (
    <div className="flex items-center justify-center border-t border-border/60 pt-3">
      <button
        type="button"
        onClick={onMore}
        disabled={pending}
        className="rounded-md px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong disabled:opacity-50"
      >
        {label ??
          (remaining === null
            ? "Show more"
            : `Show ${Math.min(step, remaining)} more`)}
      </button>
    </div>
  );
}

/** A small uppercase label for a table header cell that does not sort. */
export function HeadCell({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn(LABEL_CLASS, "truncate", className)}>{children}</span>
  );
}

/** One line of quiet text where a list would be. */
export function QuietLine({ children }: { children: ReactNode }) {
  return <p className="py-2 text-xs text-muted-foreground">{children}</p>;
}
