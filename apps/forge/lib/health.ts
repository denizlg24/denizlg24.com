import {
  FORGE_HEALTH_SITE_SEPARATOR,
  type ForgeHealthSnapshot,
  type OpsHealth,
} from "@repo/schemas/cloud";

export type CheckStatus = "ok" | "slow" | "degraded" | "down" | "unknown";

export const CHECK_STATUSES: readonly CheckStatus[] = [
  "down",
  "degraded",
  "slow",
  "unknown",
  "ok",
];

export const CHECK_STATUS_LABELS: Record<CheckStatus, string> = {
  ok: "OK",
  slow: "Slow",
  degraded: "Degraded",
  down: "Down",
  unknown: "Unknown",
};

export const CHECK_STATUS_RANK: Record<CheckStatus, number> = {
  down: 0,
  degraded: 1,
  slow: 2,
  unknown: 3,
  ok: 4,
};

const AREA_LABELS: Record<string, string> = {
  host: "Host",
  edge: "Edge",
  postgres: "Postgres",
  mongo: "MongoDB",
  redis: "Redis",
  meili: "Meilisearch",
  s3: "S3",
  storage: "Storage",
  control: "Control plane",
  scheduler: "Scheduler",
  sites: "Sites",
};

export function areaLabel(area: string): string {
  return AREA_LABELS[area] ?? area.charAt(0).toUpperCase() + area.slice(1);
}

export interface HealthRow {
  /** `area/check`, unique across the snapshot. */
  id: string;
  area: string;
  check: string;
  /** For site checks: the hostname and whether it is the container or the edge probe. */
  site: { hostname: string; probe: string } | null;
  status: CheckStatus;
  latencyMs: number | null;
  consecutiveFailures: number | null;
  lastOkAt: string | null;
  sampledAt: string | null;
  message: string | null;
}

export function healthRowsFromSnapshot(
  snapshot: ForgeHealthSnapshot,
): HealthRow[] {
  return Object.entries(snapshot.areas).flatMap(([area, checks]) =>
    Object.entries(checks).map(([check, value]) => {
      const separator = check.lastIndexOf(FORGE_HEALTH_SITE_SEPARATOR);
      return {
        id: `${area}/${check}`,
        area,
        check,
        site:
          separator > 0
            ? {
                hostname: check.slice(0, separator),
                probe: check.slice(separator + 1),
              }
            : null,
        status: value.status,
        latencyMs: value.latencyMs,
        consecutiveFailures: value.consecutiveFailures,
        lastOkAt: value.lastOkAt,
        sampledAt: value.sampledAt,
        message: value.message,
      };
    }),
  );
}

const OPS_CHECK_AREAS: Record<keyof OpsHealth["checks"], string> = {
  postgres: "postgres",
  mongodb: "mongo",
  mongot: "mongo",
  redis: "redis",
  meilisearch: "meili",
  disk: "storage",
  tunnel: "edge",
  forge: "host",
};

/** The control plane's own checks, shaped as rows, for when no sentinel answers. */
export function healthRowsFromChecks(health: OpsHealth): HealthRow[] {
  return (Object.keys(health.checks) as (keyof OpsHealth["checks"])[]).map(
    (name) => {
      const check = health.checks[name];
      const area = OPS_CHECK_AREAS[name];
      return {
        id: `${area}/${name}`,
        area,
        check: name,
        site: null,
        status: check.status,
        latencyMs: check.latencyMs,
        consecutiveFailures: null,
        lastOkAt: null,
        sampledAt: health.timestamp,
        message: check.message,
      };
    },
  );
}

export function worstStatus(rows: readonly HealthRow[]): CheckStatus {
  if (rows.length === 0) return "unknown";
  return rows.reduce<CheckStatus>(
    (worst, row) =>
      CHECK_STATUS_RANK[row.status] < CHECK_STATUS_RANK[worst]
        ? row.status
        : worst,
    "ok",
  );
}
