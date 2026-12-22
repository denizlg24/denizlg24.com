import type {
  ForgeHealthCheck,
  ForgeHealthCheckStatus,
  ForgeHealthStatus,
  ForgeHostPressure,
} from "@repo/schemas/cloud";

export type ProbeOutcome =
  | { kind: "ok"; latencyMs: number }
  /** The probed service answered and said it is degraded. */
  | { kind: "degraded"; latencyMs: number; message: string }
  | { kind: "timeout"; latencyMs: number }
  /** The agent is unavailable only because allocatable memory is too low. */
  | { kind: "starved"; latencyMs: number; message: string }
  /** Refused, reset, non-2xx, or the service reporting itself unavailable. */
  | { kind: "hard"; latencyMs: number; message: string };

export interface ProbeSample {
  outcome: ProbeOutcome;
  /** Host pressure at the moment of the sample, not at judgement time. */
  underPressure: boolean;
}

export const HARD_FAILURES_TO_DOWN = 3;
export const PRESSURED_TIMEOUTS_TO_DOWN = 6;
export const STALE_INTERVALS = 3;

export const PRESSURE_THRESHOLDS = {
  memorySome: 10,
  cpuSome: 50,
  ioFull: 10,
} as const;

export function isUnderPressure(pressure: ForgeHostPressure | null): boolean {
  if (!pressure) return false;
  return (
    (pressure.memory?.some ?? 0) >= PRESSURE_THRESHOLDS.memorySome ||
    (pressure.cpu?.some ?? 0) >= PRESSURE_THRESHOLDS.cpuSome ||
    (pressure.io?.full ?? 0) >= PRESSURE_THRESHOLDS.ioFull
  );
}

export interface Verdict {
  status: ForgeHealthCheckStatus;
  consecutiveFailures: number;
  message: string | null;
}

function trailingFailures(history: readonly ProbeSample[]): ProbeSample[] {
  const failures: ProbeSample[] = [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const sample = history[index];
    if (!sample) break;
    if (sample.outcome.kind === "ok" || sample.outcome.kind === "degraded") {
      break;
    }
    failures.push(sample);
  }
  return failures;
}

/**
 * `history` is oldest first. A run of failures only counts as "timed out under
 * pressure" when every one of them was a timeout taken while the host was
 * pressured: a busy box is allowed to be slow, but one hard failure (or a
 * timeout on an idle host) in the run means something is actually broken and
 * the short threshold applies.
 */
export function judgeCheck(
  history: readonly ProbeSample[],
  latencyBudgetMs: number,
): Verdict {
  const latest = history.at(-1);
  if (!latest) {
    return { status: "degraded", consecutiveFailures: 0, message: null };
  }
  const { outcome } = latest;
  if (outcome.kind === "ok") {
    return outcome.latencyMs > latencyBudgetMs
      ? {
          status: "slow",
          consecutiveFailures: 0,
          message: `answered in ${Math.round(outcome.latencyMs)} ms, budget ${latencyBudgetMs} ms`,
        }
      : { status: "ok", consecutiveFailures: 0, message: null };
  }
  if (outcome.kind === "degraded") {
    return {
      status: "degraded",
      consecutiveFailures: 0,
      message: outcome.message,
    };
  }

  const failures = trailingFailures(history);
  const pressuredTimeoutsOnly = failures.every(
    (sample) =>
      sample.outcome.kind === "starved" ||
      (sample.outcome.kind === "timeout" && sample.underPressure),
  );
  const threshold = pressuredTimeoutsOnly
    ? PRESSURED_TIMEOUTS_TO_DOWN
    : HARD_FAILURES_TO_DOWN;
  const count = failures.length;
  const description =
    outcome.kind === "timeout"
      ? latest.underPressure
        ? "timed out under pressure"
        : "timed out"
      : outcome.message;
  return {
    status: count >= threshold ? "down" : "degraded",
    consecutiveFailures: count,
    message: `${description} (${count}/${threshold})`,
  };
}

export interface OverallInput {
  checks: Readonly<
    Record<string, Pick<ForgeHealthCheck, "status"> | undefined>
  >;
  sampledAtMs: number | null;
  nowMs: number;
  sampleIntervalMs: number;
}

/** Only docker and the agent can take the host down; the rest degrade it. */
export function overallStatus(input: OverallInput): ForgeHealthStatus {
  if (input.sampledAtMs === null) return "starting";
  const stale =
    input.nowMs - input.sampledAtMs > STALE_INTERVALS * input.sampleIntervalMs;
  if (
    !stale &&
    (input.checks.docker?.status === "down" ||
      input.checks.agent?.status === "down")
  ) {
    return "down";
  }
  const anyNotOk = Object.values(input.checks).some(
    (check) => check !== undefined && check.status !== "ok",
  );
  return stale || anyNotOk ? "degraded" : "ok";
}
