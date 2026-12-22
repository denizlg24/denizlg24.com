"use client";

import { formatBytes, formatDurationMs } from "@repo/cloud-ui/format";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsoleSection,
  Facts,
  LoadFailure,
  MetaDot,
} from "@repo/console/page";
import {
  namespaceTieringTaskConfigSchema,
  type TaskRunStatus,
  type TieringConfigPatch,
  type TieringSettings,
} from "@repo/schemas/cloud";
import { nextCronRuns, parseCron } from "@repo/schemas/platform";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { useState } from "react";
import { toast } from "sonner";
import { Ago, Dot, TONE_TEXT, type Tone } from "@/components/marks";
import { api, errorMessage } from "@/lib/api";
import { ALL, tieringQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const CRON_PRESETS = [
  { cron: "0 3 * * *", label: "Nightly 03:00" },
  { cron: "0 */6 * * *", label: "Every 6 hours" },
  { cron: "0 4 * * 0", label: "Sundays 04:00" },
] as const;

type Thresholds = Required<
  Pick<
    TieringConfigPatch,
    | "highWatermarkPercent"
    | "targetWatermarkPercent"
    | "minAgeDays"
    | "minSizeBytes"
    | "batchCap"
    | "dryRun"
  >
>;

/** The stored values, falling back to the API's defaults where unset. */
function currentThresholds(settings: TieringSettings): Thresholds {
  const stored = namespaceTieringTaskConfigSchema.safeParse(
    settings.task?.config ?? {},
  );
  const config = stored.success ? stored.data : null;
  return {
    highWatermarkPercent:
      config?.highWatermarkPercent ?? settings.defaults.highWatermarkPercent,
    targetWatermarkPercent:
      config?.targetWatermarkPercent ??
      settings.defaults.targetWatermarkPercent,
    minAgeDays: config?.minAgeDays ?? settings.defaults.minAgeDays,
    minSizeBytes: config?.minSizeBytes ?? settings.defaults.minSizeBytes,
    batchCap: config?.batchCap ?? settings.defaults.batchCap,
    dryRun: config?.dryRun === true,
  };
}

const RUN_TONE: Record<TaskRunStatus, Tone> = {
  completed: "good",
  running: "info",
  pending: "info",
  failed: "critical",
};

function integer(min: number, max: number): (draft: string) => string | null {
  return (draft) => {
    if (!/^\d+$/.test(draft.trim())) return "Whole number";
    const value = Number(draft);
    if (value < min || value > max) return `${min}–${max}`;
    return null;
  };
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
};

function parseSize(draft: string): number | null {
  const match = draft
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/);
  if (!match) return null;
  return Math.round(Number(match[1]) * (SIZE_UNITS[match[2] ?? "b"] ?? 1));
}

function Tiering() {
  const tiering = useQuery(tieringQuery, ALL, { intervalMs: 60_000 });
  const [pending, setPending] = useState(false);
  const [cronDraft, setCronDraft] = useState<string | null>(null);
  const settings = tiering.data;
  if (!settings) {
    if (tiering.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure
        error={tiering.error}
        onRetry={() => void tiering.reload()}
      />
    );
  }

  const thresholds = currentThresholds(settings);
  const task = settings.task;
  const run = settings.lastRun;
  const cron = task?.cronExpression ?? "";

  // The API's patch schema fills omitted fields with their defaults, so every
  // write carries the full set.
  const save = async (
    patch: Partial<Thresholds> & { cronExpression?: string },
  ) => {
    setPending(true);
    try {
      const next = await api.storage.updateTiering({ ...thresholds, ...patch });
      tieringQuery.prime(ALL, next);
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    } finally {
      setPending(false);
    }
  };

  const preview = (expression: string) => {
    const runs = nextCronRuns(expression, "UTC", new Date(), 3);
    return runs.length > 0
      ? runs
          .map((at) =>
            at.toLocaleString(undefined, {
              weekday: "short",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "UTC",
            }),
          )
          .join(" · ")
      : null;
  };

  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Dot
            tone={
              task?.enabled ? (thresholds.dryRun ? "warning" : "good") : "muted"
            }
          />
          <span className="text-accent-strong">
            {!task
              ? "No tiering task"
              : !task.enabled
                ? "Disabled"
                : thresholds.dryRun
                  ? "Armed, dry run"
                  : "Armed"}
          </span>
        </span>
        <MetaDot />
        <span>{settings.mode}</span>
        <MetaDot />
        <span>{settings.taskType}</span>
        {task?.nextRunAt ? (
          <>
            <MetaDot />
            <span>
              next <Ago value={task.nextRunAt} />
            </span>
          </>
        ) : null}
      </div>

      <ConsoleSection label="Schedule">
        <Facts
          items={[
            {
              label: "Cron (UTC)",
              value: (
                <div className="flex flex-col gap-2">
                  <InlineEdit
                    label="Cron expression"
                    value={cron}
                    mono
                    placeholder="0 3 * * *"
                    display={
                      <span className="flex flex-wrap items-baseline gap-x-3">
                        <span className="font-mono">{cron || "—"}</span>
                        {cron && preview(cron) ? (
                          <span className="text-xs text-muted-foreground">
                            {preview(cron)}
                          </span>
                        ) : null}
                      </span>
                    }
                    validate={(draft) => {
                      const parsed = parseCron(draft.trim());
                      return parsed.ok ? null : parsed.error;
                    }}
                    onDraftChange={setCronDraft}
                    onCommit={(next) => save({ cronExpression: next.trim() })}
                  />
                  {cronDraft !== null && parseCron(cronDraft.trim()).ok ? (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      next {preview(cronDraft.trim())}
                    </span>
                  ) : null}
                  <div className="flex flex-wrap gap-1.5">
                    {CRON_PRESETS.filter((preset) => preset.cron !== cron).map(
                      (preset) => (
                        <button
                          key={preset.cron}
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            void save({ cronExpression: preset.cron }).catch(
                              () => {},
                            )
                          }
                          className="h-6 rounded-md bg-surface/70 px-2 text-[11px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong disabled:opacity-50 dark:bg-surface"
                        >
                          {preset.label}
                          <span className="ml-1.5 font-mono opacity-70">
                            {preset.cron}
                          </span>
                        </button>
                      ),
                    )}
                  </div>
                </div>
              ),
            },
            {
              label: "Dry run",
              value: (
                <div className="flex items-center gap-2.5">
                  <Switch
                    aria-label="Dry run"
                    checked={thresholds.dryRun}
                    disabled={pending}
                    onCheckedChange={(checked) =>
                      void save({ dryRun: checked }).catch(() => {})
                    }
                  />
                  <span className="text-xs text-muted-foreground">
                    {thresholds.dryRun
                      ? "reports, moves nothing"
                      : "moves files"}
                  </span>
                </div>
              ),
            },
          ]}
        />
      </ConsoleSection>

      <ConsoleSection label="Thresholds">
        <Facts
          items={[
            {
              label: "High watermark",
              value: (
                <InlineEdit
                  label="High watermark percent"
                  value={String(thresholds.highWatermarkPercent)}
                  display={`${thresholds.highWatermarkPercent}% hot tier fill starts a pass`}
                  inputMode="numeric"
                  validate={(draft) =>
                    integer(1, 99)(draft) ??
                    (Number(draft) <= thresholds.targetWatermarkPercent
                      ? `Above the target (${thresholds.targetWatermarkPercent}%)`
                      : null)
                  }
                  onCommit={(next) =>
                    save({ highWatermarkPercent: Number(next) })
                  }
                />
              ),
            },
            {
              label: "Target watermark",
              value: (
                <InlineEdit
                  label="Target watermark percent"
                  value={String(thresholds.targetWatermarkPercent)}
                  display={`${thresholds.targetWatermarkPercent}% where a pass stops`}
                  inputMode="numeric"
                  validate={(draft) =>
                    integer(1, 99)(draft) ??
                    (Number(draft) >= thresholds.highWatermarkPercent
                      ? `Below the high watermark (${thresholds.highWatermarkPercent}%)`
                      : null)
                  }
                  onCommit={(next) =>
                    save({ targetWatermarkPercent: Number(next) })
                  }
                />
              ),
            },
            {
              label: "Minimum age",
              value: (
                <InlineEdit
                  label="Minimum age in days"
                  value={String(thresholds.minAgeDays)}
                  display={`${thresholds.minAgeDays} days untouched`}
                  inputMode="numeric"
                  validate={integer(0, 3_650)}
                  onCommit={(next) => save({ minAgeDays: Number(next) })}
                />
              ),
            },
            {
              label: "Minimum size",
              value: (
                <InlineEdit
                  label="Minimum file size"
                  value={formatBytes(thresholds.minSizeBytes).replace(" ", "")}
                  display={formatBytes(thresholds.minSizeBytes)}
                  mono
                  validate={(draft) =>
                    parseSize(draft) === null
                      ? "A size like 500MB or 1.5GB"
                      : null
                  }
                  onCommit={(next) => {
                    const bytes = parseSize(next);
                    return bytes === null
                      ? Promise.reject(new Error("Invalid size"))
                      : save({ minSizeBytes: bytes });
                  }}
                />
              ),
            },
            {
              label: "Batch cap",
              value: (
                <InlineEdit
                  label="Files moved per pass"
                  value={String(thresholds.batchCap)}
                  display={`${thresholds.batchCap} files per pass`}
                  inputMode="numeric"
                  validate={integer(1, 1_000)}
                  onCommit={(next) => save({ batchCap: Number(next) })}
                />
              ),
            },
          ]}
        />
      </ConsoleSection>

      <ConsoleSection label="Last run">
        {run ? (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
              <Dot tone={RUN_TONE[run.status]} />
              <span className={cn(TONE_TEXT[RUN_TONE[run.status]])}>
                {run.status}
              </span>
              <MetaDot />
              <span className="text-muted-foreground">
                <Ago value={run.startedAt ?? run.createdAt} suffix />
              </span>
              {run.startedAt && run.completedAt ? (
                <>
                  <MetaDot />
                  <span className="font-mono text-xs text-muted-foreground">
                    {formatDurationMs(
                      Date.parse(run.completedAt) - Date.parse(run.startedAt),
                    )}
                  </span>
                </>
              ) : null}
            </div>
            {run.error || run.output ? (
              <pre
                className={cn(
                  "max-h-64 overflow-auto rounded-md bg-surface/50 px-3 py-2 font-mono text-xs whitespace-pre-wrap [scrollbar-width:thin]",
                  run.error ? "text-status-critical" : "text-accent-strong",
                )}
              >
                {run.error ?? run.output}
              </pre>
            ) : null}
          </div>
        ) : (
          <p className="text-[13px] text-muted-foreground">Never run</p>
        )}
      </ConsoleSection>
    </div>
  );
}

export default function TieringPage() {
  return <Tiering />;
}
