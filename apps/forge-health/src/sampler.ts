import {
  FORGE_HEALTH_SERVICE,
  type ForgeHealth,
  type ForgeHealthCheck,
} from "@repo/schemas/cloud";

import {
  EMPTY_HOST_READING,
  type HostReader,
  type HostReading,
  mergePressure,
} from "./host";
import { PROBE_SPECS, type ProbeSet } from "./probes";
import {
  isUnderPressure,
  judgeCheck,
  overallStatus,
  type ProbeSample,
} from "./verdict";

const CHECK_NAMES = ["docker", "agent", "edge", "tunnel"] as const;
type CheckName = (typeof CHECK_NAMES)[number];

const HISTORY_LIMIT = 12;
export const HOST_READ_TIMEOUT_MS = 2_000;

interface CheckState {
  history: ProbeSample[];
  lastOkAtMs: number | null;
  latencyMs: number | null;
}

export interface SamplerOptions {
  probes: ProbeSet;
  readHost: HostReader;
  sampleIntervalMs: number;
  now?: () => number;
  hostReadTimeoutMs?: number;
  /** Called after every completed sample, never after a skipped or failed one. */
  onSampled?: () => void;
}

export class HealthSampler {
  readonly #probes: ProbeSet;
  readonly #readHost: HostReader;
  readonly #intervalMs: number;
  readonly #now: () => number;
  readonly #hostReadTimeoutMs: number;
  readonly #onSampled: (() => void) | undefined;
  readonly #checks = new Map<CheckName, CheckState>();
  #host: HostReading | null = null;
  #sampledAtMs: number | null = null;
  #overruns = 0;
  #running = false;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SamplerOptions) {
    this.#probes = options.probes;
    this.#readHost = options.readHost;
    this.#intervalMs = options.sampleIntervalMs;
    this.#now = options.now ?? Date.now;
    this.#hostReadTimeoutMs = options.hostReadTimeoutMs ?? HOST_READ_TIMEOUT_MS;
    this.#onSampled = options.onSampled;
  }

  start(): void {
    if (this.#timer) return;
    const run = (): void => {
      this.tick().catch((error: unknown) => {
        console.error(
          JSON.stringify({
            level: "error",
            message: "sample failed",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      });
    };
    run();
    this.#timer = setInterval(run, this.#intervalMs);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Returns false when the previous sample was still running and this tick was skipped. */
  async tick(): Promise<boolean> {
    if (this.#running) {
      this.#overruns += 1;
      return false;
    }
    this.#running = true;
    try {
      await this.#sample();
      this.#onSampled?.();
      return true;
    } finally {
      this.#running = false;
    }
  }

  /** A hung /proc read must not stall the sample; the fields just go null. */
  async #readHostBounded(): Promise<HostReading> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<HostReading>((resolve) => {
      timer = setTimeout(
        () => resolve(EMPTY_HOST_READING),
        this.#hostReadTimeoutMs,
      );
    });
    try {
      return await Promise.race([
        this.#readHost().catch(() => EMPTY_HOST_READING),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #sample(): Promise<void> {
    const entries = CHECK_NAMES.flatMap((name) => {
      const probe = this.#probes[name];
      return probe ? [{ name, probe }] : [];
    });

    // Pressure is read on both sides of the probes: the first timeout of a
    // load spike is only visible in the reading taken after it.
    const [before, outcomes] = await Promise.all([
      this.#readHostBounded(),
      Promise.all(entries.map(({ probe }) => probe())),
    ]);
    const after = await this.#readHostBounded();
    const host: HostReading = {
      pressure: mergePressure(before.pressure, after.pressure),
      memory: after.memory ?? before.memory,
      load: after.load ?? before.load,
    };
    const underPressure = isUnderPressure(host.pressure);
    const sampledAtMs = this.#now();

    entries.forEach(({ name }, index) => {
      const outcome = outcomes[index];
      if (!outcome) return;
      const state = this.#checks.get(name) ?? {
        history: [],
        lastOkAtMs: null,
        latencyMs: null,
      };
      state.history.push({ outcome, underPressure });
      if (state.history.length > HISTORY_LIMIT) state.history.shift();
      state.latencyMs = outcome.latencyMs;
      if (outcome.kind === "ok" || outcome.kind === "degraded") {
        state.lastOkAtMs = sampledAtMs;
      }
      this.#checks.set(name, state);
    });

    this.#host = host;
    this.#sampledAtMs = sampledAtMs;
  }

  snapshot(): ForgeHealth {
    const nowMs = this.#now();
    const checks: Partial<Record<CheckName, ForgeHealthCheck>> = {};
    for (const name of CHECK_NAMES) {
      const state = this.#checks.get(name);
      if (!state) continue;
      const verdict = judgeCheck(state.history, PROBE_SPECS[name].budgetMs);
      checks[name] = {
        status: verdict.status,
        latencyMs: state.latencyMs,
        consecutiveFailures: verdict.consecutiveFailures,
        lastOkAt:
          state.lastOkAtMs === null
            ? null
            : new Date(state.lastOkAtMs).toISOString(),
        message: verdict.message,
      };
    }

    const notSampled: ForgeHealthCheck = {
      status: "degraded",
      latencyMs: null,
      consecutiveFailures: 0,
      lastOkAt: null,
      message: "not sampled yet",
    };
    const docker = checks.docker ?? notSampled;
    const agent = checks.agent ?? notSampled;

    return {
      service: FORGE_HEALTH_SERVICE,
      status: overallStatus({
        checks: { ...checks, docker, agent },
        sampledAtMs: this.#sampledAtMs,
        nowMs,
        sampleIntervalMs: this.#intervalMs,
      }),
      sampledAt:
        this.#sampledAtMs === null
          ? null
          : new Date(this.#sampledAtMs).toISOString(),
      ageMs:
        this.#sampledAtMs === null
          ? null
          : Math.max(0, nowMs - this.#sampledAtMs),
      overruns: this.#overruns,
      pressure: this.#host?.pressure ?? null,
      memory: this.#host?.memory ?? null,
      load: this.#host?.load ?? null,
      checks: {
        docker,
        agent,
        ...(checks.edge ? { edge: checks.edge } : {}),
        ...(checks.tunnel ? { tunnel: checks.tunnel } : {}),
      },
    };
  }
}
