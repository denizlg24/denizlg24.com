"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import { nextCronRuns, parseCron } from "@repo/schemas/platform";
import { cn } from "@repo/ui/utils";
import { useState } from "react";
import { CRON_PRESETS, describeCron, formatFireUtc } from "@/lib/schedule";

function NextRuns({ cron, className }: { cron: string; className?: string }) {
  const runs = nextCronRuns(cron, "UTC", new Date(), 3);
  if (runs.length === 0) {
    return (
      <span className={cn("text-xs text-status-warning", className)}>
        Never fires
      </span>
    );
  }
  return (
    <span
      className={cn(
        "flex flex-wrap gap-x-3 font-mono text-[11px] text-muted-foreground",
        className,
      )}
    >
      {runs.map((at) => (
        <time key={at.toISOString()} dateTime={at.toISOString()}>
          {formatFireUtc(at)}
        </time>
      ))}
    </span>
  );
}

export function validateCron(draft: string): string | null {
  const parsed = parseCron(draft.trim());
  return parsed.ok ? null : parsed.error;
}

/**
 * The cron line of a schedule: the expression in place, what it reads as,
 * its next three fires in UTC (the scheduler's zone) and one-click presets.
 */
export function CronEditor({
  cron,
  onCommit,
  disabled = false,
}: {
  cron: string;
  onCommit: (cron: string) => Promise<void>;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const words = cron ? describeCron(cron) : null;
  const draftOk =
    draft !== null && draft.trim() !== cron && !validateCron(draft);

  return (
    <div className="flex flex-col gap-2">
      <InlineEdit
        key={cron}
        label="Cron expression"
        value={cron}
        mono
        placeholder="0 3 * * *"
        display={
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span className="font-mono">{cron || "—"}</span>
            {words ? (
              <span className="text-xs text-muted-foreground">{words}</span>
            ) : null}
          </span>
        }
        validate={validateCron}
        onDraftChange={setDraft}
        onCommit={(next) => onCommit(next.trim())}
      />
      {draftOk && draft ? (
        <span className="flex flex-wrap items-baseline gap-x-3 text-[11px]">
          <span className="text-accent-strong">
            {describeCron(draft.trim())}
          </span>
          <NextRuns cron={draft.trim()} />
        </span>
      ) : cron && !validateCron(cron) ? (
        <NextRuns cron={cron} />
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {CRON_PRESETS.filter((preset) => preset.cron !== cron).map((preset) => (
          <button
            key={preset.cron}
            type="button"
            disabled={disabled || pending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setPending(true);
              void onCommit(preset.cron)
                .catch(() => {})
                .finally(() => setPending(false));
            }}
            className="h-6 rounded-md bg-surface/70 px-2 text-[11px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong disabled:opacity-50 dark:bg-surface"
          >
            {preset.label}
            <span className="ml-1.5 font-mono opacity-70">{preset.cron}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
