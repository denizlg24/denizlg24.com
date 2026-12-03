import {
  DEFAULT_PLATFORM_CALLER,
  type PlatformCaller,
  type SettingValue,
  settingReferences,
  settingsProperties,
} from "@repo/schemas/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";

import type { Database } from "../db";
import {
  kvSecrets,
  kvVaults,
  rmReferences,
  rmResources,
} from "../db/platform-schema";
import { NotFoundError } from "../errors";

const SITE_TYPE = "Deniz.Web/sites";
const SETTINGS_TYPE = "Deniz.Web/sites/settings";
const DATA_RESOURCE_TYPES = [
  "Deniz.Data/postgresDatabases",
  "Deniz.Data/mongoDatabases",
  "Deniz.Data/redisCaches",
] as const;
const SITE_BACKING = "deploy_target";

/** One settings resource per site; the name leaves room for slot settings. */
export const SITE_SETTINGS_NAME = "default";

export type SiteSettings = Record<string, SettingValue>;

async function findSiteResource(db: Database, targetId: string) {
  const [site] = await db
    .select()
    .from(rmResources)
    .where(
      and(
        eq(rmResources.backingType, SITE_BACKING),
        eq(rmResources.backingId, targetId),
        eq(rmResources.type, SITE_TYPE),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  return site ?? null;
}

/** Empty when the site has no settings resource, which is every site today. */
export async function readSiteSettings(
  db: Database,
  targetId: string,
): Promise<SiteSettings> {
  const site = await findSiteResource(db, targetId);
  if (!site) return {};
  const [row] = await db
    .select({ properties: rmResources.properties })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.parentId, site.id),
        eq(rmResources.type, SETTINGS_TYPE),
        eq(rmResources.name, SITE_SETTINGS_NAME),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  return row ? settingsProperties.parse(row.properties).values : {};
}

export interface WriteSiteSettingsResult {
  created: boolean;
  changed: boolean;
}

/**
 * Replaces the site's settings and rebuilds its `setting` reference edges to
 * the vault secrets they name. Requires the backfill to have registered the
 * site.
 */
export async function writeSiteSettings(
  db: Database,
  targetId: string,
  values: SiteSettings,
  caller: PlatformCaller = DEFAULT_PLATFORM_CALLER,
): Promise<WriteSiteSettingsResult> {
  const properties = settingsProperties.parse({ values });
  return db.transaction(async (tx) => {
    const [site] = await tx
      .select()
      .from(rmResources)
      .where(
        and(
          eq(rmResources.backingType, SITE_BACKING),
          eq(rmResources.backingId, targetId),
          eq(rmResources.type, SITE_TYPE),
          isNull(rmResources.deletedAt),
        ),
      )
      .limit(1);
    if (!site) {
      throw new NotFoundError(
        `Deploy target ${targetId} is not in the registry; run the backfill`,
        "SITE_NOT_REGISTERED",
      );
    }
    const [current] = await tx
      .select()
      .from(rmResources)
      .where(
        and(
          eq(rmResources.parentId, site.id),
          eq(rmResources.type, SETTINGS_TYPE),
          eq(rmResources.name, SITE_SETTINGS_NAME),
          isNull(rmResources.deletedAt),
        ),
      )
      .limit(1);

    const now = new Date();
    let changed = true;
    if (!current) {
      await tx.insert(rmResources).values({
        groupId: site.groupId,
        type: SETTINGS_TYPE,
        name: SITE_SETTINGS_NAME,
        parentId: site.id,
        properties,
        createdBy: caller,
        lastModifiedBy: caller,
      });
    } else if (
      JSON.stringify(settingsProperties.parse(current.properties)) ===
      JSON.stringify(properties)
    ) {
      changed = false;
    } else {
      await tx
        .update(rmResources)
        .set({
          properties,
          etag: current.etag + 1,
          lastModifiedAt: now,
          lastModifiedBy: caller,
        })
        .where(eq(rmResources.id, current.id));
    }

    const vaultNames = new Set<string>();
    const wanted = new Set<string>();
    const resourceNames = new Set<string>();
    for (const value of Object.values(values)) {
      for (const reference of settingReferences(value)) {
        if (reference.kind === "vault") {
          vaultNames.add(reference.vault);
          wanted.add(`${reference.vault}/${reference.secret}`);
        } else {
          resourceNames.add(reference.resource);
        }
      }
    }
    const targets: string[] = [];
    // `@resource(name)` names a data resource in the site's own group.
    if (resourceNames.size > 0) {
      const referenced = await tx
        .select({ id: rmResources.id })
        .from(rmResources)
        .where(
          and(
            eq(rmResources.groupId, site.groupId),
            inArray(rmResources.name, [...resourceNames]),
            inArray(rmResources.type, [...DATA_RESOURCE_TYPES]),
            isNull(rmResources.parentId),
            isNull(rmResources.deletedAt),
          ),
        );
      for (const row of referenced) targets.push(row.id);
    }
    if (vaultNames.size > 0) {
      const secrets = await tx
        .select({
          vault: kvVaults.name,
          secret: kvSecrets.name,
          resourceId: kvSecrets.resourceId,
        })
        .from(kvSecrets)
        .innerJoin(kvVaults, eq(kvSecrets.vaultId, kvVaults.id))
        .where(
          and(
            inArray(kvVaults.name, [...vaultNames]),
            isNull(kvSecrets.deletedAt),
          ),
        );
      for (const secret of secrets) {
        if (wanted.has(`${secret.vault}/${secret.secret}`)) {
          targets.push(secret.resourceId);
        }
      }
    }
    await tx
      .delete(rmReferences)
      .where(
        and(
          eq(rmReferences.fromResourceId, site.id),
          eq(rmReferences.kind, "setting"),
        ),
      );
    if (targets.length > 0) {
      await tx.insert(rmReferences).values(
        targets.map((toResourceId) => ({
          fromResourceId: site.id,
          toResourceId,
          kind: "setting" as const,
          createdBy: caller,
        })),
      );
    }
    return { created: !current, changed };
  });
}
