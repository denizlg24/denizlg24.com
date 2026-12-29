import type {
  VIVADO_RESOURCES,
  VivadoFlow,
  VivadoJob,
  VivadoJobStatus,
  VivadoStage,
} from "@repo/schemas/cloud";
import { DASH, formatDuration, formatSlack } from "./format";

export const FLOW_LABEL: Record<VivadoFlow, string> = {
  lint: "Lint",
  sim: "Simulate",
  synth: "Synthesize",
  impl: "Implement",
  bitstream: "Bitstream",
  script: "Script",
};

export const STATUS_LABEL: Record<VivadoJobStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

export type VivadoResource = (typeof VIVADO_RESOURCES)[number];

export function jobTitle(job: Pick<VivadoJob, "label" | "flow">): string {
  return job.label ?? FLOW_LABEL[job.flow];
}

export function jobElapsedMs(
  job: Pick<VivadoJob, "startedAt" | "finishedAt">,
  now: number,
): number | null {
  if (!job.startedAt) return null;
  const end = job.finishedAt ? Date.parse(job.finishedAt) : now;
  return Math.max(0, end - Date.parse(job.startedAt));
}

export function currentStage(
  job: Pick<VivadoJob, "stages">,
): VivadoStage | null {
  for (let index = job.stages.length - 1; index >= 0; index -= 1) {
    const stage = job.stages[index];
    if (stage?.status === "running") return stage;
  }
  return null;
}

export interface StageSegment {
  id: string;
  status: VivadoStage["status"];
  /** Null when the stage carries no start. */
  ms: number | null;
  /** Of all measured stage time, 0–1. */
  share: number;
}

export function stageSegments(
  stages: readonly VivadoStage[],
  now: number,
): StageSegment[] {
  const timed = stages.map((stage) => ({
    id: stage.id,
    status: stage.status,
    ms: stage.startedAt
      ? Math.max(
          0,
          (stage.finishedAt ? Date.parse(stage.finishedAt) : now) -
            Date.parse(stage.startedAt),
        )
      : null,
  }));
  const total = timed.reduce((sum, stage) => sum + (stage.ms ?? 0), 0);
  return timed.map((stage) => ({
    ...stage,
    share: total > 0 ? (stage.ms ?? 0) / total : 1 / timed.length,
  }));
}

export interface JobFigures {
  wnsNs: number | null;
  /** Of the clock with the least slack: the one that limits the design. */
  fmaxMhz: number | null;
  powerW: number | null;
  /** Used over available; null when the job reported none. */
  usage: Partial<
    Record<VivadoResource, { used: number; available: number; ratio: number }>
  >;
}

export function jobFigures(job: Pick<VivadoJob, "metrics">): JobFigures {
  const { metrics } = job;
  const usage: JobFigures["usage"] = {};
  for (const row of metrics?.utilization ?? []) {
    usage[row.resource] = {
      used: row.used,
      available: row.available,
      ratio: row.available > 0 ? row.used / row.available : 0,
    };
  }
  const clocks = (metrics?.timing?.clocks ?? []).filter(
    (clock) => clock.fmaxMhz !== null,
  );
  const limiting = clocks.reduce<(typeof clocks)[number] | null>(
    (worst, clock) =>
      worst === null || (clock.wnsNs ?? Infinity) < (worst.wnsNs ?? Infinity)
        ? clock
        : worst,
    null,
  );
  return {
    wnsNs: metrics?.timing?.wnsNs ?? null,
    fmaxMhz: limiting?.fmaxMhz ?? null,
    powerW: metrics?.power?.totalW ?? null,
    usage,
  };
}

export interface JobFilter {
  project?: string | null;
  status?: string | null;
  flow?: string | null;
  q?: string | null;
}

export function jobListPath(
  filter: JobFilter,
  { limit = 50, before }: { limit?: number; before?: string | null } = {},
): string {
  const search = new URLSearchParams();
  for (const key of ["project", "status", "flow", "q"] as const) {
    const value = filter[key];
    if (value) search.set(key, value);
  }
  search.set("limit", String(limit));
  if (before) search.set("before", before);
  return `jobs?${search}`;
}

const newestFirst = (left: VivadoJob, right: VivadoJob) =>
  right.createdAt.localeCompare(left.createdAt) ||
  right.id.localeCompare(left.id);

/**
 * Folds a fresh first page into the jobs already on screen. Jobs it should
 * have listed but does not were deleted or left the filter, so they go; older
 * ones stay, including any pushed off the first page by new jobs.
 */
export function mergeFirstPage(
  known: readonly VivadoJob[],
  page: { jobs: readonly VivadoJob[]; nextBefore: string | null },
): VivadoJob[] {
  if (page.nextBefore === null) return [...page.jobs].sort(newestFirst);
  const oldest = [...page.jobs].sort(newestFirst).at(-1);
  if (!oldest) return [];
  const listed = new Set(page.jobs.map((job) => job.id));
  const older = known.filter(
    (job) => !listed.has(job.id) && newestFirst(job, oldest) > 0,
  );
  return [...page.jobs, ...older].sort(newestFirst);
}

export function appendPage(
  known: readonly VivadoJob[],
  page: readonly VivadoJob[],
): VivadoJob[] {
  const byId = new Map(known.map((job) => [job.id, job]));
  for (const job of page) byId.set(job.id, job);
  return [...byId.values()].sort(newestFirst);
}

export interface CompareRow {
  label: string;
  left: string;
  right: string;
  /** Right minus left, formatted; null when either side has no figure. */
  delta: string | null;
  verdict: "better" | "worse" | "same" | null;
}

interface CompareSpec {
  label: string;
  value: (job: VivadoJob) => number | null;
  format: (value: number) => string;
  delta: (value: number) => string;
  better: "higher" | "lower";
}

const signed = (value: number, text: string) =>
  value === 0 ? text : `${value < 0 ? "−" : "+"}${text}`;

const slackSpec = (
  label: string,
  value: CompareSpec["value"],
): CompareSpec => ({
  label,
  value,
  format: formatSlack,
  delta: formatSlack,
  better: "higher",
});

const usageSpec = (resource: VivadoResource): CompareSpec => ({
  label: resource,
  value: (job) => jobFigures(job).usage[resource]?.used ?? null,
  format: (value) => value.toLocaleString("en-US"),
  delta: (value) => signed(value, Math.abs(value).toLocaleString("en-US")),
  better: "lower",
});

const COMPARE_SPECS: readonly CompareSpec[] = [
  slackSpec("WNS ns", (job) => job.metrics?.timing?.wnsNs ?? null),
  slackSpec("TNS ns", (job) => job.metrics?.timing?.tnsNs ?? null),
  slackSpec("WHS ns", (job) => job.metrics?.timing?.whsNs ?? null),
  slackSpec("THS ns", (job) => job.metrics?.timing?.thsNs ?? null),
  {
    label: "Fmax MHz",
    value: (job) => jobFigures(job).fmaxMhz,
    format: (value) => value.toFixed(1),
    delta: (value) => signed(value, Math.abs(value).toFixed(1)),
    better: "higher",
  },
  usageSpec("LUT"),
  usageSpec("LUTRAM"),
  usageSpec("FF"),
  usageSpec("BRAM"),
  usageSpec("URAM"),
  usageSpec("DSP"),
  usageSpec("IO"),
  usageSpec("BUFG"),
  usageSpec("MMCM"),
  usageSpec("PLL"),
  {
    label: "Power W",
    value: (job) => jobFigures(job).powerW,
    format: (value) => value.toFixed(3),
    delta: (value) => signed(value, Math.abs(value).toFixed(3)),
    better: "lower",
  },
  {
    label: "Critical warnings",
    value: (job) => job.messages.critical ?? 0,
    format: String,
    delta: (value) => signed(value, String(Math.abs(value))),
    better: "lower",
  },
  {
    label: "Warnings",
    value: (job) => job.messages.warning ?? 0,
    format: String,
    delta: (value) => signed(value, String(Math.abs(value))),
    better: "lower",
  },
  {
    label: "Duration",
    value: (job) => (job.finishedAt ? jobElapsedMs(job, 0) : null),
    format: formatDuration,
    delta: (value) => signed(value, formatDuration(Math.abs(value))),
    better: "lower",
  },
];

/** Figures neither job reported are left out. */
export function compareJobs(left: VivadoJob, right: VivadoJob): CompareRow[] {
  return COMPARE_SPECS.flatMap((spec) => {
    const a = spec.value(left);
    const b = spec.value(right);
    if (a === null && b === null) return [];
    const difference = a !== null && b !== null ? b - a : null;
    return [
      {
        label: spec.label,
        left: a === null ? DASH : spec.format(a),
        right: b === null ? DASH : spec.format(b),
        delta: difference === null ? null : spec.delta(difference),
        verdict:
          difference === null
            ? null
            : difference === 0
              ? "same"
              : difference > 0 === (spec.better === "higher")
                ? "better"
                : "worse",
      },
    ];
  });
}

export interface TrendPoint {
  id: string;
  title: string;
  commit: string | null;
  at: string;
  wnsNs: number | null;
  lut: number | null;
}

export interface Trend {
  from: "synth" | "place" | "route";
  points: TrendPoint[];
}

/**
 * Successful runs, oldest first. Synthesis figures are estimates, so runs are
 * only charted against runs that got equally far: the furthest stage with two
 * or more of them.
 */
export function jobTrend(jobs: readonly VivadoJob[]): Trend | null {
  for (const from of ["route", "place", "synth"] as const) {
    const runs = jobs.filter(
      (job) => job.status === "succeeded" && job.metrics?.from === from,
    );
    if (runs.length < 2) continue;
    return {
      from,
      points: [...runs]
        .sort(newestFirst)
        .reverse()
        .map((job) => {
          const figures = jobFigures(job);
          return {
            id: job.id,
            title: jobTitle(job),
            commit: job.git?.commit ?? null,
            at: job.createdAt,
            wnsNs: figures.wnsNs,
            lut: figures.usage.LUT?.used ?? null,
          };
        }),
    };
  }
  return null;
}

export function daysUntil(iso: string, now: number): number {
  return Math.floor((Date.parse(iso) - now) / 86_400_000);
}

export type UsageTone = "default" | "warning" | "critical";

export function usageTone(ratio: number): UsageTone {
  if (ratio > 1) return "critical";
  return ratio >= 0.85 ? "warning" : "default";
}
