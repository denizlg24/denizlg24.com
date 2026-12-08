import type { DeployDomainStatus } from "@repo/schemas/cloud";
import type { DeploymentFeedItem, Resource } from "@repo/schemas/platform";
import { isOpenDeployment } from "./feeds";

export interface SiteHost {
  hostname: string;
  primary: boolean;
  /** Null for the production deployment's own hostname, which has no domain row. */
  status: DeployDomainStatus | null;
  redirectTo: string | null;
}

export interface SiteSummary {
  /** What production serves: the newest production deployment that is ready. */
  production: DeploymentFeedItem | null;
  /** The newest deployment of any kind and status. */
  latest: DeploymentFeedItem | null;
  /** The newest queued, building or deploying run. */
  inFlight: DeploymentFeedItem | null;
  /** The newest superseded production run older than `production`: the rollback target. */
  previous: DeploymentFeedItem | null;
  /** The newest ready non-production run newer than `production`. */
  promotable: DeploymentFeedItem | null;
  /** Primary domain, else the first active domain, else production's hostname. */
  primaryHost: string | null;
  /** Every host but the primary: active domains first, then the rest, then production's own. */
  hosts: SiteHost[];
}

const DOMAIN_RANK: Record<DeployDomainStatus, number> = {
  active: 0,
  verifying: 1,
  pending: 2,
  failed: 3,
};

function newestFirst(
  items: readonly DeploymentFeedItem[],
): DeploymentFeedItem[] {
  return [...items].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}

function domainHosts(domains: readonly Resource[]): SiteHost[] {
  return domains.flatMap((domain) =>
    domain.type === "Deniz.Web/sites/domains"
      ? [
          {
            hostname: domain.properties.hostname,
            primary: domain.properties.isPrimary,
            status: domain.properties.status,
            redirectTo: domain.properties.redirectTo,
          },
        ]
      : [],
  );
}

/**
 * Everything a site's hero needs from its deployment feed and domain rows.
 * Order of `deployments` does not matter; domains of other sites must already
 * be filtered out.
 */
export function summarizeSite(
  deployments: readonly DeploymentFeedItem[],
  domains: readonly Resource[],
): SiteSummary {
  const sorted = newestFirst(deployments);
  const production =
    sorted.find(
      (item) => item.kind === "production" && item.status === "ready",
    ) ?? null;
  const productionAt = production ? Date.parse(production.createdAt) : null;
  const previous =
    sorted.find(
      (item) =>
        item.kind === "production" &&
        item.status === "superseded" &&
        item.id !== production?.id &&
        (productionAt === null || Date.parse(item.createdAt) < productionAt),
    ) ?? null;
  const promotable =
    sorted.find(
      (item) =>
        item.kind !== "production" &&
        item.status === "ready" &&
        (productionAt === null || Date.parse(item.createdAt) > productionAt),
    ) ?? null;

  const fromDomains = domainHosts(domains).sort(
    (a, b) =>
      Number(b.primary) - Number(a.primary) ||
      (a.status === null ? 9 : DOMAIN_RANK[a.status]) -
        (b.status === null ? 9 : DOMAIN_RANK[b.status]) ||
      a.hostname.localeCompare(b.hostname),
  );
  const all: SiteHost[] = [...fromDomains];
  if (
    production &&
    !all.some((host) => host.hostname === production.hostname)
  ) {
    all.push({
      hostname: production.hostname,
      primary: false,
      status: null,
      redirectTo: null,
    });
  }
  const primary =
    all.find((host) => host.primary) ??
    all.find((host) => host.status === "active") ??
    all.find((host) => host.status === null) ??
    null;

  return {
    production,
    latest: sorted[0] ?? null,
    inFlight: sorted.find((item) => isOpenDeployment(item.status)) ?? null,
    previous,
    promotable,
    primaryHost: primary?.hostname ?? null,
    hosts: all.filter((host) => host.hostname !== primary?.hostname),
  };
}

export type SiteAction =
  | "visit"
  | "deploy"
  | "redeploy"
  | "promote"
  | "rollback";

/**
 * The hero's one-click actions, in display order, only those that would not
 * be refused: Visit needs a host; Deploy needs the site unpaused; Redeploy a
 * production run to rebuild; Promote a newer ready preview; Rollback an older
 * superseded production run. Nothing but Visit while paused.
 */
export function siteActions(
  summary: SiteSummary,
  paused: boolean,
): SiteAction[] {
  const actions: SiteAction[] = [];
  if (summary.primaryHost) actions.push("visit");
  if (paused) return actions;
  actions.push("deploy");
  if (summary.production) actions.push("redeploy");
  if (summary.promotable) actions.push("promote");
  if (summary.previous) actions.push("rollback");
  return actions;
}

/** First line of a commit message, trimmed; null when there is none. */
export function commitTitle(message: string | null | undefined): string | null {
  const line = message?.split("\n")[0]?.trim();
  return line ? line : null;
}

export function visitUrl(hostname: string): string {
  return /^https?:\/\//.test(hostname) ? hostname : `https://${hostname}`;
}
