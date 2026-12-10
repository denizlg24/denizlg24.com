import type {
  ForgeHealthArea,
  ForgeHealthSnapshotCheck,
} from "@repo/schemas/cloud";

import type { Probe } from "./probes";
import {
  judgeCheck,
  type ProbeOutcome,
  type ProbeSample,
  STALE_INTERVALS,
} from "./verdict";

const HISTORY_LIMIT = 12;

export interface CheckDefinition {
  name: string;
  /** A success slower than this reads as `slow`. */
  budgetMs: number;
  probe: Probe;
}

export interface CheckGroupOptions {
  area: ForgeHealthArea;
  intervalMs: number;
  /** Resolved on every tick so a dynamic list (sites) follows its source. */
  checks: () => CheckDefinition[] | Promise<CheckDefinition[]>;
  /** The host sampler's latest pressure verdict, for the timeout policy. */
  underPressure: () => boolean;
  now?: () => number;
  onError?: (error: unknown) => void;
}

interface CheckState {
  budgetMs: number;
  history: ProbeSample[];
  lastOkAtMs: number | null;
  sampledAtMs: number | null;
  latencyMs: number | null;
}

/**
 * One area's checks on their own clock. Each group owns its timer and its
 * no-overlap guard, so a slow area never delays another and a skipped tick is
 * counted rather than queued.
 */
export class CheckGroup {
  readonly area: ForgeHealthArea;
  readonly intervalMs: number;
  readonly #checks: CheckGroupOptions["checks"];
  readonly #underPressure: () => boolean;
  readonly #now: () => number;
  readonly #onError: (error: unknown) => void;
  readonly #states = new Map<string, CheckState>();
  #running = false;
  #overruns = 0;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: CheckGroupOptions) {
    this.area = options.area;
    this.intervalMs = options.intervalMs;
    this.#checks = options.checks;
    this.#underPressure = options.underPressure;
    this.#now = options.now ?? Date.now;
    this.#onError = options.onError ?? (() => undefined);
  }

  get overruns(): number {
    return this.#overruns;
  }

  start(): void {
    if (this.#timer) return;
    const run = (): void => {
      this.tick().catch(this.#onError);
    };
    run();
    this.#timer = setInterval(run, this.intervalMs);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Returns false when the previous tick was still running and this one was skipped. */
  async tick(): Promise<boolean> {
    if (this.#running) {
      this.#overruns += 1;
      return false;
    }
    this.#running = true;
    try {
      await this.#sample();
      return true;
    } finally {
      this.#running = false;
    }
  }

  async #sample(): Promise<void> {
    let definitions: CheckDefinition[];
    try {
      definitions = await this.#checks();
    } catch (error) {
      this.#onError(error);
      return;
    }
    const names = new Set(definitions.map((definition) => definition.name));
    for (const name of this.#states.keys()) {
      if (!names.has(name)) this.#states.delete(name);
    }

    const outcomes = await Promise.all(
      definitions.map(
        async (definition): Promise<ProbeOutcome> =>
          definition.probe().catch(
            (error: unknown): ProbeOutcome => ({
              kind: "hard",
              latencyMs: 0,
              message:
                error instanceof Error
                  ? error.message.slice(0, 200)
                  : "probe failed",
            }),
          ),
      ),
    );
    const underPressure = this.#underPressure();
    const sampledAtMs = this.#now();

    definitions.forEach((definition, index) => {
      const outcome = outcomes[index];
      if (!outcome) return;
      const state = this.#states.get(definition.name) ?? {
        budgetMs: definition.budgetMs,
        history: [],
        lastOkAtMs: null,
        sampledAtMs: null,
        latencyMs: null,
      };
      state.budgetMs = definition.budgetMs;
      state.history.push({ outcome, underPressure });
      if (state.history.length > HISTORY_LIMIT) state.history.shift();
      state.latencyMs = outcome.latencyMs;
      state.sampledAtMs = sampledAtMs;
      if (outcome.kind === "ok" || outcome.kind === "degraded") {
        state.lastOkAtMs = sampledAtMs;
      }
      this.#states.set(definition.name, state);
    });
  }

  snapshot(): Record<string, ForgeHealthSnapshotCheck> {
    const nowMs = this.#now();
    const result: Record<string, ForgeHealthSnapshotCheck> = {};
    for (const [name, state] of this.#states) {
      const verdict = judgeCheck(state.history, state.budgetMs);
      const stale =
        state.sampledAtMs !== null &&
        nowMs - state.sampledAtMs > STALE_INTERVALS * this.intervalMs;
      result[name] = {
        status:
          stale && (verdict.status === "ok" || verdict.status === "slow")
            ? "degraded"
            : verdict.status,
        latencyMs: state.latencyMs,
        consecutiveFailures: verdict.consecutiveFailures,
        lastOkAt:
          state.lastOkAtMs === null
            ? null
            : new Date(state.lastOkAtMs).toISOString(),
        message: stale
          ? `stale: last sample ${Math.round((nowMs - (state.sampledAtMs ?? nowMs)) / 1_000)}s ago`
          : verdict.message,
        sampledAt:
          state.sampledAtMs === null
            ? null
            : new Date(state.sampledAtMs).toISOString(),
      };
    }
    return result;
  }
}
