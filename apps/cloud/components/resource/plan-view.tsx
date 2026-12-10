"use client";

import type { PropertyDiff } from "@repo/schemas/platform";
import { cn } from "@repo/ui/utils";
import { AlertTriangle, Loader2 } from "lucide-react";
import { ErrorBlock } from "@/components/console/code-block";
import { diffText, shortPath } from "@/lib/console/diff";
import type { PlanState } from "./edit-context";

const MARK: Record<PropertyDiff["kind"], string> = {
  add: "+",
  change: "~",
  remove: "−",
};

const TONE: Record<PropertyDiff["kind"], string> = {
  add: "text-status-good",
  change: "text-status-info",
  remove: "text-status-critical",
};

export function DiffLine({ diff }: { diff: PropertyDiff }) {
  return (
    <li className="grid grid-cols-[0.75rem_minmax(0,1fr)] gap-x-2 font-mono text-xs leading-5">
      <span aria-hidden className={TONE[diff.kind]}>
        {MARK[diff.kind]}
      </span>
      <span className="min-w-0 break-words">
        <span className="text-muted-foreground">{shortPath(diff.path)}</span>{" "}
        {diff.kind === "change" ? (
          <>
            <span className="text-muted-foreground line-through decoration-muted-foreground/50">
              {diffText(diff.before)}
            </span>{" "}
            <span className="text-muted-foreground">→</span>{" "}
            <span className="text-accent-strong">{diffText(diff.after)}</span>
          </>
        ) : diff.kind === "add" ? (
          <span className="text-accent-strong">{diffText(diff.after)}</span>
        ) : (
          <span className="text-muted-foreground line-through decoration-muted-foreground/50">
            {diffText(diff.before)}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * The what-if for a pending edit: the property diff, whether applying runs
 * inline or as an operation, and what would refuse it.
 */
export function PlanView({
  state,
  className,
  hideDiffs = false,
}: {
  state: PlanState;
  className?: string;
  /** Only the verdict line, for surfaces that list the changes themselves. */
  hideDiffs?: boolean;
}) {
  if (state.status === "idle") return null;
  if (state.status === "planning") {
    return (
      <p
        className={cn(
          "flex items-center gap-1.5 text-xs text-muted-foreground",
          className,
        )}
      >
        <Loader2 aria-hidden className="size-3 animate-spin" />
        What-if
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <p
        role="alert"
        className={cn("text-xs break-words text-status-critical", className)}
      >
        {state.message}
      </p>
    );
  }
  const { plan } = state;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      {!hideDiffs && plan.diffs.length > 0 ? (
        <ul className="flex flex-col">
          {plan.diffs.map((diff) => (
            <DiffLine key={diff.path} diff={diff} />
          ))}
        </ul>
      ) : null}
      <p className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
        <span>{plan.change === "noChange" ? "no change" : plan.change}</span>
        <span className="text-border">·</span>
        <span>{plan.execution === "async" ? "operation" : "inline"}</span>
        {plan.local ? (
          <>
            <span className="text-border">·</span>
            <span>local diff</span>
          </>
        ) : null}
      </p>
      {plan.warnings.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {plan.warnings.map((warning) => (
            <li
              key={warning}
              className="flex items-start gap-1.5 text-xs text-status-warning"
            >
              <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0" />
              <span className="min-w-0 break-words">{warning}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {plan.blockedBy ? <ErrorBlock error={plan.blockedBy} /> : null}
    </div>
  );
}

/** Whether a plan allows Apply: ready, something to do, nothing blocking. */
export function canApply(state: PlanState): boolean {
  return (
    state.status === "ready" &&
    state.plan.change !== "noChange" &&
    state.plan.blockedBy === null
  );
}
