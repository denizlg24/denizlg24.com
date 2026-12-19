"use client";

import { type Operation, parseResourceId } from "@repo/schemas/platform";
import { Popover, PopoverContent, PopoverTrigger } from "@repo/ui/popover";
import { cn } from "@repo/ui/utils";
import { ArrowRight, ListChecks } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { operationVerb, shortAge, shortDuration } from "@/lib/console/format";
import { TYPE_LABEL } from "@/lib/console/kinds";
import { resourceHref } from "@/lib/console/routes";
import { ALL, operationsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { ErrorBlock } from "./code-block";
import { OperationDot } from "./glyphs";
import { useNow } from "./use-now";

const BUSY_POLL_MS = 3_000;
const IDLE_POLL_MS = 20_000;
const DAY_MS = 86_400_000;

function OperationRow({
  operation,
  now,
  onNavigate,
}: {
  operation: Operation;
  now: number;
  onNavigate: () => void;
}) {
  const parsed = parseResourceId(operation.target);
  const href = resourceHref(operation.target);
  const name = parsed?.names.at(-1) ?? operation.target;
  const open =
    operation.status === "Running" || operation.status === "Accepted";
  const ended = operation.endedAt ? Date.parse(operation.endedAt) : now;
  const elapsed = ended - Date.parse(operation.startedAt);

  return (
    <li className="flex flex-col gap-0.5 py-1.5">
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <OperationDot status={operation.status} />
        <span className="shrink-0 text-muted-foreground">
          {operationVerb(operation.action)}
        </span>
        {href ? (
          <Link
            href={href}
            onClick={onNavigate}
            className="min-w-0 truncate font-medium text-accent-strong hover:underline"
          >
            {name}
          </Link>
        ) : (
          <span className="min-w-0 truncate font-mono text-xs">{name}</span>
        )}
        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
          {open ? shortDuration(elapsed) : shortAge(operation.startedAt, now)}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 pl-3.5 text-xs text-muted-foreground">
        <span className="truncate">
          {parsed ? TYPE_LABEL[parsed.type] : null}
          {operation.group ? ` · ${operation.group}` : null}
          {!open ? ` · ${shortDuration(elapsed)}` : null}
        </span>
      </div>
      {operation.error ? (
        <ErrorBlock error={operation.error} className="mt-1 ml-3.5" />
      ) : null}
    </li>
  );
}

/**
 * The sidebar's operations row: a spinner and the running count while
 * anything runs, a red dot when something failed today.
 */
export function OperationsIndicator({
  className,
  collapsed = false,
}: {
  className?: string;
  collapsed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { data, reload } = useQuery(operationsQuery, ALL);
  const running = data?.running ?? [];
  const recent = data?.recent ?? [];
  const busy = running.length > 0;
  const now = useNow(1_000, open || busy);

  useEffect(() => {
    const timer = setInterval(
      () => void reload(),
      busy ? BUSY_POLL_MS : IDLE_POLL_MS,
    );
    return () => clearInterval(timer);
  }, [busy, reload]);

  const failedToday = recent.filter(
    (operation) =>
      operation.status === "Failed" &&
      now - Date.parse(operation.startedAt) < DAY_MS,
  ).length;
  const label = busy ? `${running.length} operations running` : "Operations";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={collapsed ? label : undefined}
          className={className}
        >
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            {busy ? (
              <span className="size-3.5 animate-spin rounded-full border-[1.5px] border-status-warning/30 border-t-status-warning motion-reduce:animate-none" />
            ) : (
              <ListChecks className="size-4" />
            )}
            {failedToday > 0 && !busy ? (
              <span
                aria-hidden
                className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-status-critical"
              />
            ) : null}
          </span>
          {collapsed ? null : (
            <>
              <span className="min-w-0 flex-1 truncate text-left">
                Operations
              </span>
              {busy ? (
                <span className="shrink-0 text-xs tabular-nums text-status-warning">
                  {running.length} running
                </span>
              ) : failedToday > 0 ? (
                <span className="shrink-0 text-xs tabular-nums text-status-critical">
                  {failedToday} failed
                </span>
              ) : null}
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="end"
        sideOffset={8}
        collisionPadding={8}
        className="w-[min(24rem,calc(100vw-1rem))] p-0"
      >
        <div className="flex max-h-[min(28rem,70vh)] flex-col gap-3 overflow-y-auto px-3 py-3">
          <OperationSection
            title="Running"
            operations={running}
            now={now}
            onNavigate={() => setOpen(false)}
          />
          <OperationSection
            title="Recent"
            operations={recent.slice(0, 10)}
            now={now}
            onNavigate={() => setOpen(false)}
          />
        </div>
        <Link
          href="/operations"
          onClick={() => setOpen(false)}
          className="flex h-9 items-center gap-1.5 border-t px-3 text-xs text-muted-foreground transition-colors hover:bg-surface/70 hover:text-accent-strong"
        >
          All operations
          <ArrowRight className="size-3" />
        </Link>
      </PopoverContent>
    </Popover>
  );
}

function OperationSection({
  title,
  operations,
  now,
  onNavigate,
}: {
  title: string;
  operations: readonly Operation[];
  now: number;
  onNavigate: () => void;
}) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
        {title}
        <span className="tabular-nums text-muted-foreground/70">
          {operations.length}
        </span>
        <span className="h-px flex-1 bg-border" />
      </h3>
      {operations.length === 0 ? (
        <p className={cn("py-1 text-xs text-muted-foreground")}>—</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {operations.map((operation) => (
            <OperationRow
              key={operation.id}
              operation={operation}
              now={now}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
