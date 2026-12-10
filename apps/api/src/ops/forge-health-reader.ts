import {
  type ForgeHealth,
  type ForgeHealthSnapshot,
  type ForgeHealthSnapshotCheck,
  forgeHealthSnapshotSchema,
  type HealthCheck,
} from "@repo/schemas/cloud";

import {
  FORGE_HEALTH_STALE_MS,
  interpretForgeSentinel,
} from "./forge-health-sentinel";

export type SnapshotCheckName =
  | "postgres"
  | "mongodb"
  | "mongot"
  | "redis"
  | "meilisearch"
  | "disk"
  | "tunnel"
  | "forge";

export const SNAPSHOT_CHECK_NAMES: readonly SnapshotCheckName[] = [
  "postgres",
  "mongodb",
  "mongot",
  "redis",
  "meilisearch",
  "disk",
  "tunnel",
  "forge",
];

const SEVERITY: Record<ForgeHealthSnapshotCheck["status"], number> = {
  ok: 0,
  slow: 1,
  degraded: 2,
  down: 3,
};

function toHealthStatus(
  status: ForgeHealthSnapshotCheck["status"],
): HealthCheck["status"] {
  return status === "ok" ? "ok" : status === "down" ? "down" : "degraded";
}

/** Redis instance the API's `redis` check maps to: `REDIS_HEALTH_INSTANCES` must name it `shared`. */
export const SHARED_REDIS_INSTANCE = "shared";

const HEALTH_SEVERITY: Record<HealthCheck["status"], number> = {
  unknown: 0,
  ok: 1,
  degraded: 2,
  down: 3,
};

/**
 * The worse of two checks; an `unknown` one counts for nothing, so a source
 * that reported nothing never masks one that did.
 */
export function mergeChecks(a: HealthCheck, b: HealthCheck): HealthCheck {
  const [worse, better] =
    HEALTH_SEVERITY[b.status] > HEALTH_SEVERITY[a.status] ? [b, a] : [a, b];
  if (better.status === "unknown" || worse.status === "ok") return worse;
  return {
    status: worse.status,
    latencyMs: Math.max(worse.latencyMs ?? 0, better.latencyMs ?? 0),
    message:
      [worse.message, better.status === "ok" ? null : better.message]
        .filter((part) => part !== null)
        .join("; ") || null,
  };
}

function unreported(message: string): HealthCheck {
  return { status: "unknown", latencyMs: null, message };
}

/** The worst of several sentinel checks, named so the message says which one. */
function rollup(
  checks: Record<string, ForgeHealthSnapshotCheck> | undefined,
  select: (name: string) => boolean,
  stale: boolean,
): HealthCheck {
  const entries = Object.entries(checks ?? {}).filter(([name]) => select(name));
  if (entries.length === 0) {
    return unreported("not reported by forge-health");
  }
  const worst = entries.reduce((a, b) =>
    SEVERITY[b[1].status] > SEVERITY[a[1].status] ? b : a,
  );
  const failing = entries.filter(([, check]) => check.status !== "ok");
  const status = toHealthStatus(worst[1].status);
  const message =
    failing.length > 0
      ? failing
          .map(([name, check]) =>
            check.message
              ? `${name} (${check.message})`
              : `${name} ${check.status}`,
          )
          .join(", ")
      : null;
  return {
    status: stale && status === "ok" ? "degraded" : status,
    latencyMs: Math.max(...entries.map(([, check]) => check.latencyMs ?? 0)),
    message: stale && !message ? "forge-health sample is stale" : message,
  };
}

function toForgeHealth(snapshot: ForgeHealthSnapshot): ForgeHealth | null {
  const docker = snapshot.areas.host?.docker;
  const agent = snapshot.areas.host?.agent;
  if (!docker || !agent) return null;
  const strip = ({
    sampledAt: _sampledAt,
    ...check
  }: ForgeHealthSnapshotCheck) => check;
  const { areas, ...rest } = snapshot;
  const edge = areas.edge?.edge;
  const tunnel = areas.edge?.tunnel;
  return {
    ...rest,
    checks: {
      docker: strip(docker),
      agent: strip(agent),
      ...(edge ? { edge: strip(edge) } : {}),
      ...(tunnel ? { tunnel: strip(tunnel) } : {}),
    },
  };
}

/** Not being able to read the sentinel is the host being down; the engines are simply not known. */
export function unreadableSnapshot(
  reason: string,
  latencyMs: number,
): Record<SnapshotCheckName, HealthCheck> {
  return {
    postgres: unreported(reason),
    mongodb: unreported(reason),
    mongot: unreported(reason),
    redis: unreported(reason),
    meilisearch: unreported(reason),
    disk: unreported(reason),
    tunnel: unreported(reason),
    forge: { status: "down", latencyMs, message: reason },
  };
}

/**
 * Maps the sentinel's per-area snapshot onto the check names `OpsHealth` has
 * always carried. A slow check reads as degraded and a name the sentinel does
 * not run is `unknown`, so `service_down` (which only fires on `down`) behaves
 * as before.
 */
export function interpretForgeSnapshot(
  status: number,
  body: unknown,
  latencyMs: number,
  nowMs: number,
): Record<SnapshotCheckName, HealthCheck> {
  const parsed = forgeHealthSnapshotSchema.safeParse(body);
  if (status !== 200 || !parsed.success) {
    const reason =
      status !== 200
        ? `forge-health answered ${status}`
        : "the forge-health snapshot was unreadable";
    return unreadableSnapshot(reason, latencyMs);
  }
  const snapshot = parsed.data;
  const stale =
    snapshot.sampledAt !== null &&
    nowMs - Date.parse(snapshot.sampledAt) > FORGE_HEALTH_STALE_MS;
  const { areas } = snapshot;
  const hostBody = toForgeHealth(snapshot);

  return {
    postgres: rollup(areas.postgres, () => true, stale),
    mongodb: rollup(areas.mongo, (name) => name === "mongo", stale),
    mongot: rollup(areas.mongo, (name) => name === "mongot", stale),
    redis: rollup(areas.redis, (name) => name === SHARED_REDIS_INSTANCE, stale),
    meilisearch: rollup(areas.meili, () => true, stale),
    disk: rollup(areas.storage, (name) => name.startsWith("mount:"), stale),
    tunnel: rollup(areas.edge, (name) => name.startsWith("tunnel"), stale),
    forge: hostBody
      ? interpretForgeSentinel(200, hostBody, latencyMs, nowMs)
      : unreported("forge-health reported no host checks"),
  };
}
