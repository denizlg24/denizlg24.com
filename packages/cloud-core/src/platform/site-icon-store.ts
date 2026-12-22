import { createHash } from "node:crypto";

import {
  type IconIndex,
  type ParsedResourceId,
  type SiteIconContentType,
  siteIconContentTypeSchema,
} from "@repo/schemas/platform";
import { and, desc, eq, isNull, sql } from "drizzle-orm";

import type { Database } from "../db";
import { rmResourceGroups, rmResources } from "../db/platform-schema";
import { deployDomains, deployments, deploySiteIcons } from "../db/schema";
import { NotFoundError } from "../errors";
import { findGroupRow } from "./registry";
import { siteTargetId } from "./site-runtime";

const SITE_TYPE = "Deniz.Web/sites";
const SITE_BACKING = "deploy_target";

export interface StoredSiteIcon {
  targetId: string;
  contentType: SiteIconContentType;
  bytes: Uint8Array;
  sourceUrl: string;
  hash: string;
  fetchedAt: Date;
}

export interface SiteIconInput {
  contentType: SiteIconContentType;
  bytes: Uint8Array;
  sourceUrl: string;
}

export function iconEtag(
  icon: Pick<StoredSiteIcon, "hash" | "contentType">,
): string {
  const digest = createHash("sha256")
    .update(`${icon.hash}:${icon.contentType}`)
    .digest("hex");
  return `"${digest.slice(0, 32)}"`;
}

/** A later fetch replaces the earlier icon; the hash changes only with the bytes. */
export async function saveSiteIcon(
  db: Database,
  targetId: string,
  input: SiteIconInput,
): Promise<StoredSiteIcon> {
  const hash = createHash("sha256").update(input.bytes).digest("hex");
  const values = {
    contentType: input.contentType,
    bytes: input.bytes,
    sourceUrl: input.sourceUrl,
    hash,
  };
  const [row] = await db
    .insert(deploySiteIcons)
    .values({ targetId, ...values })
    .onConflictDoUpdate({
      target: deploySiteIcons.targetId,
      set: { ...values, fetchedAt: sql`now()` },
    })
    .returning();
  if (!row) throw new Error("site icon upsert returned no row");
  return toStored(row);
}

function toStored(row: typeof deploySiteIcons.$inferSelect): StoredSiteIcon {
  return {
    targetId: row.targetId,
    contentType: siteIconContentTypeSchema.parse(row.contentType),
    bytes: row.bytes,
    sourceUrl: row.sourceUrl,
    hash: row.hash,
    fetchedAt: row.fetchedAt,
  };
}

function iconNotFound(): NotFoundError {
  return new NotFoundError("No icon is stored", "ICON_NOT_FOUND");
}

export async function findSiteIconByTarget(
  db: Database,
  targetId: string,
): Promise<StoredSiteIcon | null> {
  const [row] = await db
    .select()
    .from(deploySiteIcons)
    .where(eq(deploySiteIcons.targetId, targetId))
    .limit(1);
  return row ? toStored(row) : null;
}

export async function getSiteIcon(
  db: Database,
  siteId: ParsedResourceId,
): Promise<StoredSiteIcon> {
  const icon = await findSiteIconByTarget(db, await siteTargetId(db, siteId));
  if (!icon) throw iconNotFound();
  return icon;
}

export interface IconSiteCandidate {
  site: string;
  /** When the site's newest ready production deployment became ready; null when it has none. */
  latestReadyAt: Date | null;
}

/**
 * The site that speaks for a group: the one named like the group's `product`
 * tag, otherwise the one whose newest ready production deployment is most
 * recent. Sites without a ready production deployment come last; remaining
 * ties go to the name that sorts first.
 */
export function pickGroupIconSite(
  candidates: readonly IconSiteCandidate[],
  product: string | undefined,
): string | null {
  if (product !== undefined) {
    const named = candidates.find((candidate) => candidate.site === product);
    if (named) return named.site;
  }
  const ordered = [...candidates].sort((a, b) => {
    const left = a.latestReadyAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    const right = b.latestReadyAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    if (left !== right) return right - left;
    return a.site < b.site ? -1 : a.site > b.site ? 1 : 0;
  });
  return ordered[0]?.site ?? null;
}

interface IconRow {
  group: string;
  tags: Record<string, string>;
  site: string;
  targetId: string;
  hash: string;
  latestReadyAt: Date | null;
}

async function iconRows(db: Database, group?: string): Promise<IconRow[]> {
  const rows = await db
    .select({
      group: rmResourceGroups.name,
      tags: rmResourceGroups.tags,
      site: rmResources.name,
      targetId: deploySiteIcons.targetId,
      hash: deploySiteIcons.hash,
      latestReadyAt: sql<
        string | null
      >`(select max(${deployments.readyAt}) from ${deployments} where ${deployments.targetId} = ${deploySiteIcons.targetId} and ${deployments.kind} = 'production' and ${deployments.status} = 'ready')`,
    })
    .from(deploySiteIcons)
    .innerJoin(
      rmResources,
      and(
        eq(rmResources.backingType, SITE_BACKING),
        eq(rmResources.backingId, sql`${deploySiteIcons.targetId}::text`),
        eq(rmResources.type, SITE_TYPE),
        isNull(rmResources.deletedAt),
      ),
    )
    .innerJoin(
      rmResourceGroups,
      and(
        eq(rmResourceGroups.id, rmResources.groupId),
        isNull(rmResourceGroups.deletedAt),
        group === undefined ? undefined : eq(rmResourceGroups.name, group),
      ),
    );
  return rows.map((row) => ({
    ...row,
    latestReadyAt: row.latestReadyAt ? new Date(row.latestReadyAt) : null,
  }));
}

function groupIconsOf(rows: readonly IconRow[]): Map<string, IconRow> {
  const byGroup = new Map<string, IconRow[]>();
  for (const row of rows) {
    byGroup.set(row.group, [...(byGroup.get(row.group) ?? []), row]);
  }
  const picked = new Map<string, IconRow>();
  for (const [group, members] of byGroup) {
    const site = pickGroupIconSite(members, members[0]?.tags.product);
    const row = members.find((member) => member.site === site);
    if (row) picked.set(group, row);
  }
  return picked;
}

/** One read for the whole estate: which sites and groups have an icon, and the hash to cache by. */
export async function listIconIndex(db: Database): Promise<IconIndex> {
  const rows = await iconRows(db);
  const groups = [...groupIconsOf(rows)].map(([group, row]) => ({
    group,
    site: row.site,
    hash: row.hash,
  }));
  return {
    sites: rows
      .map((row) => ({ group: row.group, site: row.site, hash: row.hash }))
      .sort((a, b) =>
        `${a.group}/${a.site}`.localeCompare(`${b.group}/${b.site}`),
      ),
    groups: groups.sort((a, b) => a.group.localeCompare(b.group)),
  };
}

export async function getGroupIcon(
  db: Database,
  group: string,
): Promise<StoredSiteIcon> {
  await findGroupRow(db, group);
  const row = groupIconsOf(await iconRows(db, group)).get(group);
  const icon = row ? await findSiteIconByTarget(db, row.targetId) : null;
  if (!icon) throw iconNotFound();
  return icon;
}

/**
 * The host a site's icon is read from: its primary domain once that is
 * active and serving, else the hostname of its newest ready production
 * deployment. Null when the site has never been ready.
 */
export async function resolveIconHostname(
  db: Database,
  targetId: string,
): Promise<string | null> {
  const [domain] = await db
    .select({ hostname: deployDomains.hostname })
    .from(deployDomains)
    .where(
      and(
        eq(deployDomains.targetId, targetId),
        eq(deployDomains.isPrimary, true),
        eq(deployDomains.status, "active"),
        isNull(deployDomains.retiredAt),
        isNull(deployDomains.redirectTo),
      ),
    )
    .limit(1);
  if (domain) return domain.hostname;
  const [deployment] = await db
    .select({ hostname: deployments.hostname })
    .from(deployments)
    .where(
      and(
        eq(deployments.targetId, targetId),
        eq(deployments.kind, "production"),
        eq(deployments.status, "ready"),
      ),
    )
    .orderBy(
      sql`${deployments.readyAt} desc nulls last`,
      desc(deployments.createdAt),
    )
    .limit(1);
  return deployment?.hostname ?? null;
}
