import type {
  HostJob,
  HostJobProgress,
  HostJobStatus,
} from "@repo/schemas/cloud";

export const STATUS_LABEL: Record<HostJobStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

const GIB = 1024 ** 3;

/** Lines that set a script up rather than say what it does. */
const PREAMBLE = /^(#|set\s+[-+]|export\s+\w+=|cd\s+\S+$|$)/;

/** The label, or the first line of the command that does something. */
export function jobTitle(job: Pick<HostJob, "label" | "command">): string {
  if (job.label) return job.label;
  const lines = job.command.split("\n").map((line) => line.trim());
  return (
    lines.find((line) => !PREAMBLE.test(line)) ??
    lines.find((line) => line !== "") ??
    ""
  );
}

export function jobElapsedMs(
  job: Pick<HostJob, "startedAt" | "finishedAt">,
  now: number,
): number | null {
  if (!job.startedAt) return null;
  const end = job.finishedAt ? Date.parse(job.finishedAt) : now;
  return Math.max(0, end - Date.parse(job.startedAt));
}

/** Two units at most: `42s`, `12m 05s`, `3h 12m`, `3d 4h`. */
export function formatSpan(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  if (minutes === 0) return `${seconds}s`;
  if (hours === 0) return `${minutes}m ${pad(seconds % 60)}s`;
  if (hours < 24) return `${hours}h ${pad(minutes % 60)}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Whole minutes without empty units: 90 is `1h 30m`, 1440 is `1d`. */
export function formatMinutes(minutes: number): string {
  const parts = [
    [Math.floor(minutes / 1_440), "d"],
    [Math.floor(minutes / 60) % 24, "h"],
    [minutes % 60, "m"],
  ] as const;
  return (
    parts
      .filter(([value]) => value > 0)
      .map(([value, unit]) => `${value}${unit}`)
      .join(" ") || "0m"
  );
}

const MINUTES = { d: 1_440, h: 60, m: 1 } as const;

/** `90`, `90m`, `1.5h`, `1d 12h` in minutes; null when it is none of these. */
export function parseMinutes(text: string): number | null {
  const compact = text.toLowerCase().replace(/\s+/g, "");
  if (/^\d+$/.test(compact)) return Number(compact);
  const match = compact.match(
    /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+)m)?$/,
  );
  if (!match || compact === "") return null;
  const [, days = "0", hours = "0", minutes = "0"] = match;
  return Math.round(
    Number(days) * MINUTES.d + Number(hours) * MINUTES.h + Number(minutes),
  );
}

export function progressRatio(
  progress: Pick<HostJobProgress, "done" | "total"> | null,
): number | null {
  if (!progress || progress.total <= 0) return null;
  return Math.max(0, Math.min(1, progress.done / progress.total));
}

/** Rounds down, so that 100% means all of it. */
export function formatProgressPercent(ratio: number | null): string {
  if (ratio === null) return "—";
  const percent = Math.floor(ratio * 1_000) / 10;
  return `${percent < 10 && percent > 0 ? percent.toFixed(1) : Math.floor(percent)}%`;
}

export function formatProgressCount(
  progress: Pick<HostJobProgress, "done" | "total">,
): string {
  const number = (value: number) =>
    value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return `${number(progress.done)} / ${number(progress.total)}`;
}

/** How long is left and when that is; null without an estimate. */
export function etaParts(
  etaAt: string | null | undefined,
  now: number,
): { left: string; at: string } | null {
  if (!etaAt) return null;
  const at = Date.parse(etaAt);
  if (Number.isNaN(at)) return null;
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const sameDay = date.toDateString() === new Date(now).toDateString();
  // By calendar day: a week ahead, the weekday would read as today.
  const daysAhead = Math.round(
    (new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) /
      86_400_000,
  );
  const day = sameDay
    ? ""
    : `${date.toLocaleDateString(
        "en-GB",
        daysAhead <= 6
          ? { weekday: "short" }
          : { day: "numeric", month: "short" },
      )} `;
  return { left: at <= now ? "due" : formatSpan(at - now), at: day + time };
}

/** Cores in use now, or on average once the job has ended. */
export function jobCores(
  job: Pick<HostJob, "status" | "usage" | "startedAt" | "finishedAt">,
  now: number,
): number | null {
  if (!job.usage) return null;
  if (job.status === "running") return job.usage.cpus;
  const elapsed = jobElapsedMs(job, now);
  return elapsed ? job.usage.cpuSeconds / (elapsed / 1_000) : null;
}

export function formatCores(cores: number | null): string {
  return cores === null ? "—" : cores.toFixed(1);
}

/** Percent of the job's memory limit. */
export function memoryPercent(bytes: number, memoryGb: number): number {
  return (bytes / (memoryGb * GIB)) * 100;
}

const WAITING_LABEL = {
  cpus: "CPUs",
  memory: "memory",
  disk: "disk",
  clone: "the clone",
} as const;

/** What holds a queued job back; null when it is only its turn. */
export function waitReason(
  job: Pick<HostJob, "status" | "waitingFor">,
  queuePaused: boolean,
): string | null {
  if (job.status !== "queued") return null;
  if (queuePaused) return "Queue paused";
  return job.waitingFor ? `Waits for ${WAITING_LABEL[job.waitingFor]}` : null;
}

/** `Failed · exit 2`; the code only when it adds something. */
export function outcomeLabel(
  job: Pick<HostJob, "status" | "exitCode">,
): string {
  const label = STATUS_LABEL[job.status];
  return job.exitCode === null || job.exitCode === 0
    ? label
    : `${label} · exit ${job.exitCode}`;
}
