import {
  type AgentHealth,
  agentHealthSchema,
  DISK_UNAVAILABLE_PERCENT,
  MIN_MEMORY_MB,
} from "@repo/schemas/cloud";

import type { ForgeHealthConfig } from "./config";
import type { ProbeOutcome } from "./verdict";

export type FetchLike = (
  input: string,
  init?: RequestInit & { unix?: string },
) => Promise<Response>;

export type Probe = () => Promise<ProbeOutcome>;

export interface ProbeSpec {
  timeoutMs: number;
  /** A success slower than this reads as `slow`. */
  budgetMs: number;
}

export const PROBE_SPECS = {
  docker: { timeoutMs: 3_000, budgetMs: 1_000 },
  agent: { timeoutMs: 8_000, budgetMs: 4_000 },
  edge: { timeoutMs: 3_000, budgetMs: 1_000 },
  tunnel: { timeoutMs: 3_000, budgetMs: 1_000 },
} as const satisfies Record<string, ProbeSpec>;

type Classified =
  | { kind: "ok" }
  | { kind: "degraded"; message: string }
  | { kind: "starved"; message: string }
  | { kind: "hard"; message: string };

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

/**
 * Owns the timeout and the latency measurement so each probe only decides what
 * a response means. A timeout is its own outcome rather than a hard failure,
 * because whether it counts depends on host pressure, which is the sampler's
 * business.
 */
export async function runProbe(
  timeoutMs: number,
  request: (signal: AbortSignal) => Promise<Classified>,
  now: () => number = performance.now.bind(performance),
): Promise<ProbeOutcome> {
  const startedAt = now();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The abort signal only helps a request that honours it; the race makes the
  // bound hold for one that does not.
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("probe timed out");
      error.name = "TimeoutError";
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    const classified = await Promise.race([
      request(controller.signal),
      deadline,
    ]);
    return { ...classified, latencyMs: now() - startedAt };
  } catch (error) {
    const latencyMs = now() - startedAt;
    if (isTimeout(error)) return { kind: "timeout", latencyMs };
    return {
      kind: "hard",
      latencyMs,
      message:
        error instanceof Error ? error.message.slice(0, 200) : "request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function dockerProbe(
  socketPath: string,
  fetchImplementation: FetchLike = fetch,
): Probe {
  return () =>
    runProbe(PROBE_SPECS.docker.timeoutMs, async (signal) => {
      const response = await fetchImplementation("http://localhost/_ping", {
        unix: socketPath,
        signal,
      });
      await response.body?.cancel();
      return response.ok
        ? { kind: "ok" }
        : {
            kind: "hard",
            message: `docker /_ping answered ${response.status}`,
          };
    });
}

type AgentBody = AgentHealth;

/**
 * The agent folds three unrelated causes into `unavailable`. Only low
 * allocatable memory is a pressure symptom, and only when Docker answers and
 * no disk is erroring or full; anything it cannot confirm stays hard.
 */
function classifyUnavailable(data: AgentBody): Classified {
  if (data.docker?.reachable === false) {
    return {
      kind: "hard",
      message: `docker: ${data.docker.error ?? "daemon unreachable"}`,
    };
  }
  const disks = [data.disk, data.buildDisk].filter(
    (disk) => disk !== undefined,
  );
  const brokenDisk = disks.find(
    (disk) =>
      (disk.error ?? null) !== null ||
      (disk.usedPercent ?? 0) >= DISK_UNAVAILABLE_PERCENT,
  );
  if (brokenDisk) {
    return {
      kind: "hard",
      message: `disk: ${brokenDisk.error ?? `${brokenDisk.usedPercent}% used`}`,
    };
  }
  const allocatableMb = data.memory?.allocatableMb;
  if (
    data.docker?.reachable === true &&
    disks.length > 0 &&
    allocatableMb !== null &&
    allocatableMb !== undefined &&
    allocatableMb < MIN_MEMORY_MB
  ) {
    return {
      kind: "starved",
      message: `memory: ${allocatableMb} MB allocatable, minimum ${MIN_MEMORY_MB} MB`,
    };
  }
  return { kind: "hard", message: "agent reports unavailable" };
}

export function classifyAgentResponse(
  httpStatus: number,
  body: unknown,
): Classified {
  const parsed = agentHealthSchema.safeParse(body);
  const data = parsed.success ? parsed.data : null;
  if (data?.status === "unavailable") return classifyUnavailable(data);
  if (httpStatus < 200 || httpStatus >= 300) {
    return { kind: "hard", message: `agent answered ${httpStatus}` };
  }
  if (!data) {
    return { kind: "hard", message: "agent body does not match its schema" };
  }
  if (data.status === "degraded") {
    return { kind: "degraded", message: "agent reports degraded" };
  }
  return { kind: "ok" };
}

/**
 * The body is read inside the probe's timeout: a 200 whose body never finishes
 * is a timeout, and a 200 whose body is not JSON is a hard failure rather than
 * a pass.
 */
export function agentProbe(
  url: string,
  fetchImplementation: FetchLike = fetch,
): Probe {
  return () =>
    runProbe(PROBE_SPECS.agent.timeoutMs, async (signal) => {
      const response = await fetchImplementation(url, { signal });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        if (response.ok) throw new Error("agent body is not JSON");
      }
      return classifyAgentResponse(response.status, body);
    });
}

/**
 * `maxStatus` exists because Caddy answers requests for hosts it has no route
 * for with a 404: any response under 500 proves the edge is serving, whereas
 * cloudflared's `/ready` is only meaningful as a 2xx.
 */
export function httpProbe(
  url: string,
  spec: ProbeSpec,
  maxStatus: number,
  fetchImplementation: FetchLike = fetch,
): Probe {
  return () =>
    runProbe(spec.timeoutMs, async (signal) => {
      const response = await fetchImplementation(url, {
        signal,
        redirect: "manual",
      });
      await response.body?.cancel();
      return response.status < maxStatus
        ? { kind: "ok" }
        : { kind: "hard", message: `answered ${response.status}` };
    });
}

export interface ProbeSet {
  docker: Probe;
  agent: Probe;
  edge?: Probe;
  tunnel?: Probe;
}

export function createProbes(
  config: ForgeHealthConfig,
  fetchImplementation: FetchLike = fetch,
): ProbeSet {
  return {
    docker: dockerProbe(config.dockerSocket, fetchImplementation),
    agent: agentProbe(config.agentHealthUrl, fetchImplementation),
    ...(config.edgeUrl
      ? {
          edge: httpProbe(
            config.edgeUrl,
            PROBE_SPECS.edge,
            500,
            fetchImplementation,
          ),
        }
      : {}),
    ...(config.tunnelReadyUrl
      ? {
          tunnel: httpProbe(
            config.tunnelReadyUrl,
            PROBE_SPECS.tunnel,
            300,
            fetchImplementation,
          ),
        }
      : {}),
  };
}
