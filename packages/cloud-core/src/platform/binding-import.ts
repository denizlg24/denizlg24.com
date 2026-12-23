import {
  type DeploymentKind,
  parseBindingReference,
} from "@repo/schemas/cloud";
import {
  type ResourceReferenceProperty,
  resourceNameSchema,
  type SettingValue,
} from "@repo/schemas/platform";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import type { Database } from "../db";
import { rmResources } from "../db/platform-schema";
import {
  type DeployEnvVarRow,
  deployEnvironments,
  deployEnvVars,
  deployTargets,
} from "../db/schema";
import { referencesForRow } from "../deploy/env";
import {
  type ConnectedResource,
  findConnectedResources,
} from "../resources/resources";
import { isProvidedEnvRow } from "./platform-env";
import { findReferencedResource, referenceSiteOf } from "./resource-references";
import { SITE_SETTINGS_NAME, slotSettingsName } from "./settings";
import type { SkippedImport } from "./vault-import";

export interface BindingImportSite {
  targetId: string;
  group: string;
  site: string;
}

export interface PlannedReference extends BindingImportSite {
  key: string;
  document: string;
  value: SettingValue;
}

export interface BindingImportPlan {
  references: PlannedReference[];
  /** Keys only, with why no setting was planned for them. */
  unconverted: SkippedImport[];
}

/**
 * The settings document a legacy row's scope belongs in; null when there is
 * none, which includes an environment whose name is `default`.
 */
export function settingsDocumentFor(
  row: Pick<DeployEnvVarRow, "scope" | "environmentId">,
  environmentNames: ReadonlyMap<string, string>,
): string | null {
  if (row.scope === "all") return SITE_SETTINGS_NAME;
  if (row.scope !== "environment") return row.scope;
  const name = environmentNames.get(row.environmentId ?? "");
  return name === undefined || name === SITE_SETTINGS_NAME ? null : name;
}

interface Slot {
  deploymentKind: DeploymentKind;
  environmentId: string | null;
  environmentName: string | null;
}

const PROPERTIES: Record<string, ResourceReferenceProperty> = {
  url: "connectionString",
  host: "host",
  port: "port",
  user: "username",
  password: "password",
  database: "database",
};

const DATABASE_NAMESPACES = {
  "database.postgres": "postgres",
  "database.mongodb": "mongodb",
  "database.redis": "redis",
} as const;

function databaseReference(reference: string) {
  const parsed = parseBindingReference(reference);
  if (!parsed) return null;
  const { namespace, field } = parsed;
  if (
    namespace !== "database.postgres" &&
    namespace !== "database.mongodb" &&
    namespace !== "database.redis"
  ) {
    return null;
  }
  const property = PROPERTIES[field];
  return property ? { kind: DATABASE_NAMESPACES[namespace], property } : null;
}

/**
 * What the legacy resolver would pick, or `ambiguous` when only the age of a
 * connection decides it.
 */
function legacyPick(
  connected: readonly ConnectedResource[],
): string | null | "ambiguous" {
  const [first] = connected;
  if (!first) return null;
  const rank = ({ connection }: ConnectedResource) =>
    `${connection.environmentId === null}:${connection.envPrefix !== ""}`;
  const tied = new Set(
    connected
      .filter((entry) => rank(entry) === rank(first))
      .map((entry) => entry.resource.id),
  );
  return tied.size === 1 ? first.resource.id : "ambiguous";
}

class Unconvertible extends Error {}

async function referenceName(
  db: Database,
  input: {
    projectId: string;
    groupId: string;
    targetId: string;
    document: string;
    kind: "postgres" | "mongodb" | "redis";
    slots: readonly Slot[];
  },
): Promise<string> {
  const picks = new Map<Slot, string>();
  let legacyName = "";
  for (const slot of input.slots) {
    const connected = await findConnectedResources(db, {
      projectId: input.projectId,
      kind: input.kind,
      deploymentKind: slot.deploymentKind,
      environmentId: slot.environmentId,
    });
    const pick = legacyPick(connected);
    if (pick === "ambiguous") {
      throw new Unconvertible(`several ${input.kind} databases connected`);
    }
    if (pick !== null) {
      picks.set(slot, pick);
      legacyName =
        connected.find((entry) => entry.resource.id === pick)?.resource.name ??
        "";
    }
  }
  const [id, ...others] = new Set(picks.values());
  if (id === undefined) {
    throw new Unconvertible(`no ${input.kind} database connected`);
  }
  if (others.length > 0) {
    throw new Unconvertible(`${input.kind} database differs between slots`);
  }

  const [registered] = await db
    .select({ name: rmResources.name })
    .from(rmResources)
    .where(
      and(
        eq(rmResources.backingType, "resource"),
        eq(rmResources.backingId, id),
        isNull(rmResources.deletedAt),
      ),
    )
    .limit(1);
  const name = registered?.name ?? legacyName;
  if (!resourceNameSchema.safeParse(name).success) {
    throw new Unconvertible("the database has no name a reference can use");
  }
  for (const slot of picks.keys()) {
    const found = await findReferencedResource(
      db,
      { groupId: input.groupId, targetId: input.targetId },
      name,
      {
        ...slot,
        ownDocument:
          slotSettingsName({
            kind: slot.deploymentKind,
            environmentName: slot.environmentName,
          }) === input.document,
      },
    );
    if (found?.id !== id) {
      throw new Unconvertible(
        "a reference by name would not reach that database",
      );
    }
  }
  return name;
}

/**
 * Turns legacy `database.*` bindings, and templates made of them, into
 * resource settings. Reads only. A row converts when every slot it serves
 * resolves it to the same database; rows the platform source still reads
 * itself are left alone.
 */
export async function planBindingImport(
  db: Database,
  sites: readonly BindingImportSite[],
): Promise<BindingImportPlan> {
  const plan: BindingImportPlan = { references: [], unconverted: [] };
  for (const site of sites) {
    const [target] = await db
      .select({ projectId: deployTargets.projectId })
      .from(deployTargets)
      .where(eq(deployTargets.id, site.targetId))
      .limit(1);
    const registry = await referenceSiteOf(db, site.targetId);
    const rows = await db
      .select()
      .from(deployEnvVars)
      .where(
        and(
          eq(deployEnvVars.targetId, site.targetId),
          inArray(deployEnvVars.source, ["binding", "template"]),
        ),
      )
      .orderBy(asc(deployEnvVars.key), asc(deployEnvVars.id));
    if (!target || !registry) continue;
    const environments = await db
      .select({ id: deployEnvironments.id, name: deployEnvironments.name })
      .from(deployEnvironments)
      .where(eq(deployEnvironments.targetId, site.targetId))
      .orderBy(asc(deployEnvironments.name));
    const names = new Map(environments.map((row) => [row.id, row.name]));
    const everySlot: Slot[] = [
      {
        deploymentKind: "production",
        environmentId: null,
        environmentName: null,
      },
      { deploymentKind: "preview", environmentId: null, environmentName: null },
      ...environments.map((environment) => ({
        deploymentKind: "environment" as const,
        environmentId: environment.id,
        environmentName: environment.name,
      })),
    ];
    const allRows = await db
      .select({
        key: deployEnvVars.key,
        scope: deployEnvVars.scope,
        environmentId: deployEnvVars.environmentId,
      })
      .from(deployEnvVars)
      .where(eq(deployEnvVars.targetId, site.targetId));

    for (const row of rows) {
      if (isProvidedEnvRow(row)) continue;
      const label = `${site.site}/${row.key}`;
      const document = settingsDocumentFor(row, names);
      if (document === null) {
        plan.unconverted.push({ label, reason: "no document for its scope" });
        continue;
      }
      // Slots where the key has a row of its own are that document's business.
      const scoped = new Set(
        allRows
          .filter((other) => other.key === row.key && other.scope !== "all")
          .map((other) => settingsDocumentFor(other, names)),
      );
      const slots = everySlot.filter((slot) => {
        const own = slotSettingsName({
          kind: slot.deploymentKind,
          environmentName: slot.environmentName,
        });
        return document === SITE_SETTINGS_NAME
          ? !scoped.has(own)
          : own === document;
      });
      try {
        const references = referencesForRow(row);
        if (references.length === 0) {
          throw new Unconvertible("template without a database reference");
        }
        const converted = new Map<
          string,
          { resource: string; property: ResourceReferenceProperty }
        >();
        for (const reference of references) {
          const database = databaseReference(reference);
          if (!database) {
            throw new Unconvertible(
              "mixes database values with ones no setting can express",
            );
          }
          converted.set(reference, {
            resource: await referenceName(db, {
              projectId: target.projectId,
              groupId: registry.groupId,
              targetId: site.targetId,
              document,
              kind: database.kind,
              slots,
            }),
            property: database.property,
          });
        }
        let value: SettingValue;
        const [only] = converted.values();
        if (row.source === "binding" && only) {
          value = { kind: "resource", ...only };
        } else {
          let template = row.template ?? "";
          for (const [reference, { resource, property }] of converted) {
            template = template
              .split(`\${${reference}}`)
              .join(`\${@resource(${resource}).${property}}`);
          }
          value = { kind: "template", template };
        }
        plan.references.push({ ...site, key: row.key, document, value });
      } catch (error) {
        if (!(error instanceof Unconvertible)) throw error;
        plan.unconverted.push({ label, reason: error.message });
      }
    }
  }
  return plan;
}
