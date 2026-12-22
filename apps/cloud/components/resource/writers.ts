import {
  type PlatformErrorDetail,
  type PropertyDiff,
  parseResourceId,
  type Resource,
  type ResourceType,
  type Tags,
  type UpdateSecretRequest,
  type WhatIfChangeKind,
} from "@repo/schemas/platform";
import { diffValues } from "@/lib/console/diff";
import { platform, type WriteResult } from "@/lib/platform";

/** A proposed edit: properties shallow-merge, tags replace, as PATCH does. */
export interface ProposedChange {
  properties?: Record<string, unknown>;
  tags?: Tags;
}

export interface Plan {
  change: WhatIfChangeKind;
  diffs: PropertyDiff[];
  execution: "sync" | "async";
  blockedBy: PlatformErrorDetail | null;
  /** Computed in the browser because the API has no what-if for the type. */
  local: boolean;
  /** Valid but probably unintended (a schedule across a DST change). */
  warnings: string[];
}

export interface Writer {
  plan(change: ProposedChange): Promise<Plan>;
  apply(change: ProposedChange, etag: string | null): Promise<WriteResult>;
}

interface Base {
  id: string;
  type: ResourceType;
  properties: Record<string, unknown>;
  tags: Tags;
}

function groupOf(id: string): string {
  return parseResourceId(id)?.group ?? "";
}

/** Providers own these; the generic what-if and PATCH reach them. */
function genericWriter(base: Base | null, id: string): Writer {
  return {
    async plan(change) {
      const result = await platform.writes.whatIf(groupOf(id), {
        resources: [
          {
            id,
            operation: base ? "patch" : "put",
            properties: change.properties,
            tags: change.tags,
          },
        ],
      });
      const [planned] = result.changes;
      if (!planned) {
        return {
          change: "noChange",
          diffs: [],
          execution: "sync",
          blockedBy: null,
          local: false,
          warnings: [],
        };
      }
      return {
        change: planned.change,
        diffs: planned.diffs,
        execution: planned.execution,
        blockedBy: planned.blockedBy,
        local: false,
        warnings: planned.warnings ?? [],
      };
    },
    apply(change, etag) {
      return base
        ? platform.writes.patch(id, change, { ifMatch: etag ?? undefined })
        : platform.writes.put(id, change, { ifNoneMatch: "*" });
    },
  };
}

function localPlan(base: Base, change: ProposedChange): Plan {
  const merged = { ...base.properties, ...change.properties };
  const diffs = [
    ...diffValues(base.properties, merged, "properties"),
    ...(change.tags ? diffValues(base.tags, change.tags, "tags") : []),
  ];
  return {
    change: diffs.length > 0 ? "modify" : "noChange",
    diffs,
    execution: "sync",
    blockedBy: null,
    local: true,
    warnings: [],
  };
}

function nullableString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : null;
}

function secretWriter(base: Base): Writer {
  return {
    plan: async (change) => localPlan(base, change),
    apply(change, etag) {
      const properties = change.properties ?? {};
      const body: UpdateSecretRequest = {
        enabled:
          typeof properties.enabled === "boolean"
            ? properties.enabled
            : undefined,
        contentType: nullableString(properties.contentType),
        notBefore: nullableString(properties.notBefore),
        expiresAt: nullableString(properties.expiresAt),
        tags: change.tags,
      };
      return platform.vault.updateSecret(base.id, body, {
        ifMatch: etag ?? undefined,
      });
    },
  };
}

function vaultWriter(base: Base): Writer {
  return {
    plan: async (change) => localPlan(base, change),
    apply(change, etag) {
      const properties = change.properties ?? {};
      const retention = properties.softDeleteRetentionDays;
      const purge = properties.purgeProtection;
      return platform.vault.put(
        base.id,
        {
          tags: change.tags,
          properties: {
            softDeleteRetentionDays:
              typeof retention === "number" ? retention : undefined,
            purgeProtection: typeof purge === "boolean" ? purge : undefined,
          },
        },
        { ifMatch: etag ?? undefined },
      );
    },
  };
}

/** Types the registry holds but no provider writes; shown read-only. */
const READ_ONLY: readonly ResourceType[] = [
  "Deniz.KeyVault/vaults/keys",
  "Deniz.Identity/managedIdentities",
  "Deniz.Identity/servicePrincipals",
  "Deniz.Network/dnsRecords",
  "Deniz.External/endpoints",
  "Deniz.Web/sites/deployments",
  "Deniz.Scheduler/schedulers",
];

/** How edits to a resource are planned and applied; null when it is read-only. */
export function writerFor(resource: Resource): Writer | null {
  const base: Base = {
    id: resource.id,
    type: resource.type,
    properties: resource.properties,
    tags: resource.tags,
  };
  if (READ_ONLY.includes(resource.type)) return null;
  if (resource.type === "Deniz.KeyVault/vaults/secrets") {
    return secretWriter(base);
  }
  if (resource.type === "Deniz.KeyVault/vaults") return vaultWriter(base);
  return genericWriter(base, resource.id);
}

/** The writer for a resource that may not exist yet (a site's settings). */
export function upsertWriter(id: string, resource: Resource | null): Writer {
  return genericWriter(
    resource
      ? {
          id: resource.id,
          type: resource.type,
          properties: resource.properties,
          tags: resource.tags,
        }
      : null,
    id,
  );
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/**
 * The writer behind the create page. Vaults are created through their own
 * route, which the what-if does not plan, so their plan is the local diff
 * from nothing; everything else plans and applies through the registry.
 */
export function createWriter(type: ResourceType, id: string): Writer {
  if (type !== "Deniz.KeyVault/vaults") return upsertWriter(id, null);
  return {
    plan: async (change) => {
      const diffs = [
        ...diffValues({}, change.properties ?? {}, "properties"),
        ...diffValues({}, change.tags ?? {}, "tags"),
      ];
      return {
        change: "create",
        diffs,
        execution: "sync",
        blockedBy: null,
        local: true,
        warnings: [],
      };
    },
    apply(change) {
      const properties = change.properties ?? {};
      const purge = properties.purgeProtection;
      return platform.vault.put(
        id,
        {
          tags: change.tags,
          properties: {
            softDeleteRetentionDays: numberOrUndefined(
              properties.softDeleteRetentionDays,
            ),
            purgeProtection: typeof purge === "boolean" ? purge : undefined,
          },
        },
        { ifNoneMatch: "*" },
      );
    },
  };
}

/** Re-sends a failed create: the row exists now, so no `If-None-Match`. */
export function retryWriter(type: ResourceType, id: string): Writer {
  const create = createWriter(type, id);
  return {
    plan: create.plan,
    apply: (change) =>
      type === "Deniz.KeyVault/vaults"
        ? create.apply(change, null)
        : platform.writes.put(id, change, {}),
  };
}
