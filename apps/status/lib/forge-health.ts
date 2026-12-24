import {
  FORGE_HEALTH_SITE_SEPARATOR,
  type ForgeHealthCheckStatus,
  type ForgeHealthSnapshot,
  forgeHealthSnapshotSchema,
} from "@repo/schemas/cloud";
import { appOrigins } from "./catalog";
import type { Evidence, Health } from "./model";

export type ForgeHealthReader = { url: string; token: string };

/**
 * Both must be set; either missing keeps the collector's own probes. The
 * sentinel's site ids are hostnames, so most services line up through
 * `appOrigins`; a hostname that does not belongs in `SITE_SERVICE_OVERRIDES`.
 */
export function forgeHealthReaderFromEnv(
  env: Record<string, string | undefined> = process.env,
): ForgeHealthReader | null {
  const url = env.STATUS_FORGE_HEALTH_URL?.trim();
  const token = env.STATUS_FORGE_HEALTH_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

export const SITE_SERVICE_OVERRIDES: Readonly<Record<string, string>> = {};

export function serviceIdForSite(
  hostname: string,
  origins: Readonly<Record<string, string>> = appOrigins,
): string | null {
  const override = SITE_SERVICE_OVERRIDES[hostname];
  if (override) return override;
  for (const [id, origin] of Object.entries(origins)) {
    if (new URL(origin).hostname === hostname) return id;
  }
  return null;
}

/** A slow answer still answered: capacity is the sentinel's metric, not a status-page degradation. */
function toHealth(status: ForgeHealthCheckStatus): Health {
  return status === "down"
    ? "down"
    : status === "degraded"
      ? "degraded"
      : "operational";
}

const AREA_SERVICES: Readonly<
  Record<string, { serviceId: string; label: string }>
> = {
  "host/docker": { serviceId: "deploy-agent", label: "Docker" },
  "host/agent": { serviceId: "deploy-agent", label: "Deploy agent" },
  "edge/edge": { serviceId: "edge", label: "Proxy" },
  "edge/tunnel": { serviceId: "tunnel", label: "Apps tunnel" },
  "edge/tunnel-platform": { serviceId: "tunnel", label: "Platform tunnel" },
  "mongo/mongo": { serviceId: "mongodb", label: "Ping" },
  "mongo/mongot": { serviceId: "mongot", label: "Readiness" },
  "storage/metadata": { serviceId: "posix", label: "Metadata service" },
  "storage/smb": { serviceId: "smb", label: "SMB" },
  "control/api": { serviceId: "api", label: "Liveness" },
  "control/deep": { serviceId: "deep-health", label: "Deep transaction" },
};
/** Areas whose check names are configured on the host, not fixed. */
const AREA_DEFAULTS: Readonly<Record<string, string>> = {
  postgres: "postgres",
  redis: "redis",
  meili: "meilisearch",
  s3: "objectStorage",
  storage: "disk",
  scheduler: "scheduler",
};

/** The sentinel's own checks; the `sites` area is `siteEvidence`'s. */
export function areaEvidence(
  snapshot: ForgeHealthSnapshot,
  fallbackAt: string,
): { evidence: SiteEvidence[]; unmapped: string[] } {
  const evidence: SiteEvidence[] = [];
  const unmapped: string[] = [];
  for (const [area, checks] of Object.entries(snapshot.areas)) {
    if (area === "sites") continue;
    for (const [name, check] of Object.entries(checks)) {
      const mapped = AREA_SERVICES[`${area}/${name}`];
      const serviceId = mapped?.serviceId ?? AREA_DEFAULTS[area];
      if (!serviceId) {
        unmapped.push(`${area}/${name}`);
        continue;
      }
      evidence.push({
        serviceId,
        evidence: {
          source: `Host sentinel · ${mapped?.label ?? name}`,
          status: toHealth(check.status),
          at: check.sampledAt ?? fallbackAt,
          latencyMs: check.latencyMs,
          detail: check.message,
        },
      });
    }
  }
  return { evidence, unmapped };
}

export type SiteEvidence = { serviceId: string; evidence: Evidence };

/**
 * One evidence item per sentinel site check, attributed to its catalog
 * service. Sites that map to no service are returned in `unmapped` so the
 * collector can warn instead of silently dropping them. Every service in
 * `origins` with no site gets one `unknown` item, so a missing site never
 * reads as healthy.
 */
export function siteEvidence(
  snapshot: ForgeHealthSnapshot,
  fallbackAt: string,
  origins: Readonly<Record<string, string>> = appOrigins,
): { evidence: SiteEvidence[]; unmapped: string[] } {
  const evidence: SiteEvidence[] = [];
  const unmapped = new Set<string>();
  for (const [name, check] of Object.entries(snapshot.areas.sites ?? {})) {
    const separator = name.lastIndexOf(FORGE_HEALTH_SITE_SEPARATOR);
    const hostname = separator === -1 ? name : name.slice(0, separator);
    const target = separator === -1 ? "site" : name.slice(separator + 1);
    const serviceId = serviceIdForSite(hostname, origins);
    if (!serviceId) {
      unmapped.add(hostname);
      continue;
    }
    evidence.push({
      serviceId,
      evidence: {
        source: `Application runtime · ${target}`,
        status: toHealth(check.status),
        at: check.sampledAt ?? fallbackAt,
        latencyMs: check.latencyMs,
        detail: check.message,
      },
    });
  }
  const covered = new Set(evidence.map((item) => item.serviceId));
  for (const serviceId of Object.keys(origins)) {
    if (covered.has(serviceId)) continue;
    evidence.push({
      serviceId,
      evidence: {
        source: "Application runtime",
        status: "unknown",
        at: fallbackAt,
        latencyMs: null,
        detail: "Not in the forge-health site list",
      },
    });
  }
  return { evidence, unmapped: [...unmapped] };
}

/**
 * Rejects on a non-2xx answer, a network error or a body that is not a
 * snapshot. The collector's `provider()` wrapper turns that into a warning and
 * `unknown` app services, so callers need no handling of their own.
 */
export async function fetchForgeHealthSnapshot(
  reader: ForgeHealthReader,
  fetcher: typeof fetch = fetch,
): Promise<ForgeHealthSnapshot> {
  const response = await fetcher(new URL("/v1/snapshot", reader.url), {
    headers: { authorization: `Bearer ${reader.token}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return forgeHealthSnapshotSchema.parse(await response.json());
}
