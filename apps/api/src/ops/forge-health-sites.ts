import type { Database } from "@repo/cloud-core";
import {
  deployDomains,
  deployments,
  deployTargets,
} from "@repo/cloud-core/db/schema";
import type { ForgeHealthSite } from "@repo/schemas/cloud";
import { and, eq, isNotNull, isNull } from "drizzle-orm";

import { liveDeploymentOrder } from "../deploy/ops";

export interface SiteSlotRow {
  targetId: string;
  /** The target's stable name; the check name when no domain is primary. */
  targetName: string;
  /** The slot's own generated hostname; the fallback when no domain is primary. */
  deploymentHostname: string;
  healthPath: string;
  port: number;
}

export interface SiteDomainRow {
  targetId: string;
  hostname: string;
  isPrimary: boolean;
  redirectTo: string | null;
}

/**
 * `slots` must be ordered by `liveDeploymentOrder` (latest `readyAt` first): a
 * target can have several ready production rows around a rollover and only the
 * first is live. Domains are expected
 * pre-filtered to active, unretired ones.
 */
export function buildForgeHealthSites(
  slots: readonly SiteSlotRow[],
  domains: readonly SiteDomainRow[],
): ForgeHealthSite[] {
  const seen = new Set<string>();
  const sites: ForgeHealthSite[] = [];
  for (const slot of slots) {
    if (seen.has(slot.targetId)) continue;
    seen.add(slot.targetId);
    const primary = domains.find(
      (domain) =>
        domain.targetId === slot.targetId &&
        domain.isPrimary &&
        domain.redirectTo === null,
    );
    const healthPath = slot.healthPath.startsWith("/")
      ? slot.healthPath
      : `/${slot.healthPath}`;
    sites.push({
      name: primary?.hostname ?? slot.targetName,
      hostname: primary?.hostname ?? slot.deploymentHostname,
      healthPath,
      containerUrl: `http://127.0.0.1:${slot.port}${healthPath}`,
    });
  }
  return sites.sort((a, b) =>
    (a.name ?? a.hostname).localeCompare(b.name ?? b.hostname),
  );
}

/** Production slots that are live, with the address to probe them at. */
export async function listForgeHealthSites(
  db: Database,
): Promise<ForgeHealthSite[]> {
  const [slotRows, domainRows] = await Promise.all([
    db
      .select({
        targetId: deployments.targetId,
        targetName: deployTargets.name,
        deploymentHostname: deployments.hostname,
        healthPath: deployTargets.healthPath,
        port: deployments.port,
      })
      .from(deployments)
      .innerJoin(deployTargets, eq(deployTargets.id, deployments.targetId))
      .where(
        and(
          eq(deployments.kind, "production"),
          eq(deployments.status, "ready"),
          isNotNull(deployments.port),
          isNull(deployTargets.pausedAt),
        ),
      )
      .orderBy(liveDeploymentOrder),
    db
      .select({
        targetId: deployDomains.targetId,
        hostname: deployDomains.hostname,
        isPrimary: deployDomains.isPrimary,
        redirectTo: deployDomains.redirectTo,
      })
      .from(deployDomains)
      .where(
        and(
          eq(deployDomains.status, "active"),
          isNull(deployDomains.retiredAt),
        ),
      ),
  ]);
  const slots = slotRows.flatMap((row) =>
    row.port === null ? [] : [{ ...row, port: row.port }],
  );
  return buildForgeHealthSites(slots, domainRows);
}
