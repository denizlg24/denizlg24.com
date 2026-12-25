import type { DeploymentKind } from "@repo/schemas/cloud";
import {
  DEFAULT_PLATFORM_CALLER,
  type PlatformCaller,
  type SettingValue,
  settingReferences,
  settingsProperties,
} from "@repo/schemas/platform";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import type { Database } from "../db";
import {
  kvSecrets,
  kvVaults,
  rmReferences,
  rmResources,
} from "../db/platform-schema";
import { deployTargets } from "../db/schema";
import { NotFoundError } from "../errors";
import type { Executor, Transaction } from "./executor";
import { referencedResourceIds } from "./resource-references";

const SITE_TYPE = "Deniz.Web/sites";
const SETTINGS_TYPE = "Deniz.Web/sites/settings";
const SITE_BACKING = "deploy_target";

/**
 * The settings document every deployment of a site reads. Documents named
 * `production`, `preview` or after a custom environment are read by that slot
 * alone and win over it key by key.
 */
export const SITE_SETTINGS_NAME = "default";

export function slotSettingsName(slot: {
  kind: DeploymentKind;
  environmentName?: string | null;
}): string | null {
  const name =
    slot.kind === "environment" ? (slot.environmentName ?? null) : slot.kind;
  return name === SITE_SETTINGS_NAME ? null : name;
}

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

export async function settingsDocuments(executor: Executor, siteRowId: string) {
  const rows = await executor
    .select({
      id: rmResources.id,
      name: rmResources.name,
      properties: rmResources.properties,
    })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.parentId, siteRowId),
        eq(rmResources.type, SETTINGS_TYPE),
        isNull(rmResources.deletedAt),
      ),
    )
    .orderBy(asc(rmResources.name));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    values: settingsProperties.parse(row.properties).values,
  }));
}

/** One document; empty when it does not exist. */
export async function readSiteSettings(
  db: Database,
  targetId: string,
  name: string = SITE_SETTINGS_NAME,
): Promise<SiteSettings> {
  const site = await findSiteResource(db, targetId);
  if (!site) return {};
  const documents = await settingsDocuments(db, site.id);
  return documents.find((document) => document.name === name)?.values ?? {};
}

export interface SlotDocuments {
  settings: SiteSettings;
  /** Keys whose value comes from the slot's own document. */
  ownKeys: ReadonlySet<string>;
  /** False for an unregistered site too. */
  hasDefault: boolean;
}

export interface SettingsSlotRef {
  kind: DeploymentKind;
  environmentName?: string | null;
  /** Reads its own document alone, never `default`. */
  isolated?: boolean;
}

export async function readSlotDocuments(
  db: Database,
  targetId: string,
  slot: SettingsSlotRef,
): Promise<SlotDocuments> {
  const site = await findSiteResource(db, targetId);
  const documents = site ? await settingsDocuments(db, site.id) : [];
  const named = (name: string | null) =>
    documents.find((document) => document.name === name)?.values;
  const shared = named(SITE_SETTINGS_NAME);
  const own = named(slotSettingsName(slot));
  return {
    settings: slot.isolated ? { ...own } : { ...shared, ...own },
    ownKeys: new Set(Object.keys(own ?? {})),
    hasDefault: shared !== undefined,
  };
}

/** What one deployment slot reads: `default` with the slot's document over it. */
export async function readSlotSettings(
  db: Database,
  targetId: string,
  slot: SettingsSlotRef,
): Promise<SiteSettings> {
  return (await readSlotDocuments(db, targetId, slot)).settings;
}

/**
 * Serialises everything that changes what a site's deployments resolve against
 * a settings source switch. Child inserts take a key share on this row, so
 * they wait too.
 */
export async function lockSiteSettings(tx: Transaction, targetId: string) {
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
    .limit(1)
    .for("update");
  return site ?? null;
}

/**
 * `lockSiteSettings` for every site of a project, for writes that change what
 * all of them resolve. Ordered, so two such writes cannot deadlock.
 */
export async function lockProjectSiteSettings(
  tx: Transaction,
  projectId: string,
): Promise<void> {
  const targets = await tx
    .select({ id: deployTargets.id })
    .from(deployTargets)
    .where(eq(deployTargets.projectId, projectId))
    .orderBy(asc(deployTargets.id));
  for (const target of targets) await lockSiteSettings(tx, target.id);
}

/**
 * Rebuilds the site's `setting` reference edges from every settings document.
 * `@resource(name)` names a data resource in the site's own group, or one
 * connected to its target.
 */
export async function syncSettingReferences(
  tx: Transaction,
  site: { id: string; groupId: string },
  targetId: string,
  caller: PlatformCaller,
): Promise<void> {
  const documents = await settingsDocuments(tx, site.id);
  const vaultNames = new Set<string>();
  const wanted = new Set<string>();
  const resourceNames = new Set<string>();
  for (const document of documents) {
    for (const value of Object.values(document.values)) {
      for (const reference of settingReferences(value)) {
        if (reference.kind === "vault") {
          vaultNames.add(reference.vault);
          wanted.add(`${reference.vault}/${reference.secret}`);
        } else {
          resourceNames.add(reference.resource);
        }
      }
    }
  }
  const targets = new Set<string>();
  if (resourceNames.size > 0) {
    const referenced = await referencedResourceIds(
      tx,
      { groupId: site.groupId, targetId },
      [...resourceNames],
    );
    for (const id of referenced) targets.add(id);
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
        targets.add(secret.resourceId);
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
  if (targets.size > 0) {
    await tx.insert(rmReferences).values(
      [...targets].map((toResourceId) => ({
        fromResourceId: site.id,
        toResourceId,
        kind: "setting" as const,
        createdBy: caller,
      })),
    );
  }
}

export interface WriteSiteSettingsResult {
  created: boolean;
  changed: boolean;
}

/**
 * Replaces one of the site's settings documents and rebuilds its `setting`
 * reference edges. Requires the backfill to have registered the site.
 */
export async function writeSiteSettings(
  db: Database,
  targetId: string,
  values: SiteSettings,
  caller: PlatformCaller = DEFAULT_PLATFORM_CALLER,
  name: string = SITE_SETTINGS_NAME,
): Promise<WriteSiteSettingsResult> {
  return db.transaction(async (tx) => {
    const site = await lockSiteSettings(tx, targetId);
    if (!site) {
      throw new NotFoundError(
        `Deploy target ${targetId} is not in the registry; run the backfill`,
        "SITE_NOT_REGISTERED",
      );
    }
    return writeLockedSettings(tx, site, targetId, values, caller, name);
  });
}

/** `writeSiteSettings` for a caller already holding `lockSiteSettings`. */
export async function writeLockedSettings(
  tx: Transaction,
  site: { id: string; groupId: string },
  targetId: string,
  values: SiteSettings,
  caller: PlatformCaller,
  name: string,
): Promise<WriteSiteSettingsResult> {
  const properties = settingsProperties.parse({ values });
  const [current] = await tx
    .select()
    .from(rmResources)
    .where(
      and(
        eq(rmResources.parentId, site.id),
        eq(rmResources.type, SETTINGS_TYPE),
        eq(rmResources.name, name),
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
      name,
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

  await syncSettingReferences(tx, site, targetId, caller);
  return { created: !current, changed };
}
