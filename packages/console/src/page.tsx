"use client";

import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, type ReactNode } from "react";

export const LABEL_CLASS =
  "text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground";

/** The console's content column. */
export function ConsolePage({
  className,
  width = "default",
  children,
}: {
  className?: string;
  width?: "narrow" | "default" | "wide";
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col gap-10 px-4 pt-6 pb-16 md:px-8 md:pt-8",
        width === "narrow" && "max-w-4xl",
        width === "default" && "max-w-7xl",
        width === "wide" && "max-w-[96rem]",
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface Crumb {
  href: string;
  label: string;
  mono?: boolean;
}

/** The quiet line above a record title: where it sits. */
export function Crumbs({
  crumbs,
  className,
}: {
  crumbs: readonly Crumb[];
  className?: string;
}) {
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {crumbs.map((crumb, index) => (
          <Fragment key={crumb.href}>
            {index > 0 ? (
              <li aria-hidden className="text-border">
                /
              </li>
            ) : null}
            <li className="min-w-0">
              <Link
                href={crumb.href}
                className={cn(
                  "truncate transition-colors hover:text-accent-strong",
                  crumb.mono && "font-mono text-[11px]",
                )}
              >
                {crumb.label}
              </Link>
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}

/** A middot between meta items. */
export function MetaDot() {
  return (
    <span aria-hidden className="text-border">
      ·
    </span>
  );
}

/**
 * The page or record heading: crumbs, an optional mark, the Calistoga title,
 * the actions (at most one filled button) and a mono meta row.
 */
export function ConsoleTitle({
  title,
  crumbs = [],
  mark,
  meta,
  actions,
  children,
}: {
  title: ReactNode;
  crumbs?: readonly Crumb[];
  mark?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** Lines under the meta row: a warning, a pending change. */
  children?: ReactNode;
}) {
  const indent = mark ? "sm:pl-[3.25rem]" : "";
  return (
    <header className="flex flex-col gap-2">
      <Crumbs crumbs={crumbs} className="pb-1" />
      <div className="flex items-start gap-3">
        {mark ? (
          <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-md border bg-surface/60 text-accent-strong">
            {mark}
          </span>
        ) : null}
        <h1 className="min-w-0 flex-1 font-calistoga text-3xl leading-tight break-words text-accent-strong">
          {title}
        </h1>
        {actions ? (
          <div className="flex shrink-0 items-center gap-1.5 pt-1">
            {actions}
          </div>
        ) : null}
      </div>
      {meta ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted-foreground",
            indent,
          )}
        >
          {meta}
        </div>
      ) : null}
      {children ? (
        <div className={cn("flex flex-col gap-2 pt-2", indent)}>{children}</div>
      ) : null}
    </header>
  );
}

export interface Tab {
  href: string;
  label: string;
  badge?: ReactNode;
  /** `exact` for the first tab, which every other tab's href starts with. */
  exact?: boolean;
}

/** A record's tabs, under its title. Tabs are routes. */
export function ConsoleTabs({
  tabs,
  className,
}: {
  tabs: readonly Tab[];
  className?: string;
}) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Sections"
      className={cn(
        "-mt-4 flex h-10 items-stretch gap-5 overflow-x-auto border-b [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {tabs.map((tab) => {
        const active = tab.exact
          ? pathname === tab.href
          : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative -mb-px flex shrink-0 items-center gap-1.5 text-[13px] transition-colors",
              "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5",
              active
                ? "font-medium text-accent-strong after:bg-accent-strong"
                : "text-muted-foreground hover:text-accent-strong",
            )}
          >
            {tab.label}
            {tab.badge !== undefined && tab.badge !== null ? (
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {tab.badge}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** A section: an uppercase label running into a hairline, a count, actions. */
export function ConsoleSection({
  label,
  count,
  actions,
  className,
  children,
}: {
  label: ReactNode;
  count?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <h2 className={cn(LABEL_CLASS, "flex min-h-7 items-center gap-2")}>
        <span className="shrink-0">{label}</span>
        {count !== undefined && count !== null ? (
          <span className="tabular-nums text-muted-foreground/70">{count}</span>
        ) : null}
        <span className="h-px flex-1 bg-border" />
        {actions ? (
          <span className="flex shrink-0 items-center gap-1 normal-case tracking-normal">
            {actions}
          </span>
        ) : null}
      </h2>
      {children}
    </section>
  );
}

export interface Figure {
  label: string;
  value: ReactNode;
  href?: string;
  tone?: "default" | "good" | "warning" | "critical" | "muted";
  detail?: ReactNode;
}

const FIGURE_TONE: Record<NonNullable<Figure["tone"]>, string> = {
  default: "text-accent-strong",
  good: "text-status-good",
  warning: "text-status-warning",
  critical: "text-status-critical",
  muted: "text-muted-foreground",
};

/** The quiet line of figures at the top of an overview. */
export function Figures({ figures }: { figures: readonly Figure[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3 lg:flex lg:flex-wrap lg:gap-x-12">
      {figures.map((figure) => {
        const body = (
          <>
            <dt className={LABEL_CLASS}>{figure.label}</dt>
            <dd
              className={cn(
                "mt-1 font-calistoga text-3xl leading-none tabular-nums",
                FIGURE_TONE[figure.tone ?? "default"],
              )}
            >
              {figure.value}
            </dd>
            {figure.detail ? (
              <dd className="mt-1 text-xs text-muted-foreground">
                {figure.detail}
              </dd>
            ) : null}
          </>
        );
        return figure.href ? (
          <Link
            key={figure.label}
            href={figure.href}
            className="group -m-1 rounded-md p-1 transition-colors hover:bg-surface/60"
          >
            {body}
          </Link>
        ) : (
          <div key={figure.label}>{body}</div>
        );
      })}
    </dl>
  );
}

/** A label/value grid for a record's facts. */
export function Facts({
  items,
  className,
}: {
  items: readonly { label: string; value: ReactNode }[];
  className?: string;
}) {
  return (
    <dl
      className={cn(
        "grid grid-cols-1 gap-x-8 sm:grid-cols-[10rem_minmax(0,1fr)]",
        className,
      )}
    >
      {items.map((item) => (
        <Fragment key={item.label}>
          <dt className="pt-2.5 text-xs text-muted-foreground sm:border-b sm:border-border/60 sm:py-2.5">
            {item.label}
          </dt>
          <dd className="min-w-0 border-b border-border/60 pb-2.5 text-[13px] text-accent-strong sm:py-2.5">
            {item.value}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** A row in a console table: hover surface, the first link covers the row. */
export const TABLE_ROW =
  "relative -mx-2 px-2 transition-colors hover:bg-surface/60 has-[a:focus-visible]:bg-surface/70";
/** The link that makes a whole row clickable. */
export const ROW_LINK =
  "min-w-0 truncate text-[13px] font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none";
/** Lift a control above the row link so it stays clickable. */
export const ROW_CONTROL = "relative z-10";

/** What an empty list shows: a label, an optional single action. */
export function EmptyLine({
  label,
  action,
}: {
  label: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 border-y border-dashed border-border/70 py-6 text-[13px] text-muted-foreground">
      <span className="flex-1">{label}</span>
      {action}
    </div>
  );
}

/** What a page shows when its first read failed. */
export function LoadFailure({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-center gap-3 py-10 text-sm text-status-critical"
    >
      <span>{error ?? "Request failed"}</span>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="text-xs text-muted-foreground underline-offset-4 hover:text-accent-strong hover:underline"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}
