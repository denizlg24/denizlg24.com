import { deployApi } from "@repo/cloud-ui/deploy/api";
import type { Deployment } from "@repo/schemas/cloud";
import {
  type ActivityEntry,
  type DeploymentFeedItem,
  type IconIndex,
  isResourceType,
  LIST_LIMIT_MAX,
  type Lock,
  type Operation,
  type Resource,
  type ResourceGroup,
  type ResourceReference,
  type ResourceType,
  type SchedulerRun,
  type SecretVersion,
} from "@repo/schemas/platform";
import { collectAll, platform, type Tagged } from "./platform";
import { createQuery } from "./platform-store";
import { schedulerApi } from "./scheduler-api";

/** Single-key families use this key. */
export const ALL = "all";

/** Which sites and groups have an icon; the console requests no icon outside it. */
export const iconIndexQuery = createQuery<IconIndex>(() =>
  platform.icons.index(),
);

export const groupsQuery = createQuery<ResourceGroup[]>(() =>
  platform.groups.all(),
);

/** Every live top-level resource; the estate is small enough to hold whole. */
export const estateQuery = createQuery<Resource[]>(() =>
  platform.resources.all(),
);

export const secretsQuery = createQuery<Resource[]>(() =>
  platform.resources.all({ type: "Deniz.KeyVault/vaults/secrets" }),
);

export const groupQuery = createQuery<Tagged<ResourceGroup>>((group) =>
  platform.groups.get(group),
);

export interface GroupContents {
  resources: Resource[];
  slots: Resource[];
  secrets: Resource[];
}

export const groupContentsQuery = createQuery<GroupContents>(async (group) => {
  const [resources, slots, secrets] = await Promise.all([
    platform.groups.allResources(group),
    platform.groups.allResources(group, { type: "Deniz.Web/sites/slots" }),
    platform.groups.allResources(group, {
      type: "Deniz.KeyVault/vaults/secrets",
    }),
  ]);
  return { resources, slots, secrets };
});

export const groupReferencesQuery = createQuery<ResourceReference[]>((group) =>
  platform.groups.references(group),
);

export const groupLocksQuery = createQuery<Lock[]>((group) =>
  platform.groups.locks(group),
);

const ACTIVITY_LIMIT = 100;

export const groupActivityQuery = createQuery<ActivityEntry[]>(
  async (group) =>
    (await platform.groups.activity(group, { limit: ACTIVITY_LIMIT })).value,
);

export const activityQuery = createQuery<ActivityEntry[]>(
  async () => (await platform.activity.list({ limit: ACTIVITY_LIMIT })).value,
);

export const resourceQuery = createQuery<Tagged<Resource>>((id) =>
  platform.resources.get(id),
);

/** `GET /resources?q=`: a case-insensitive substring of the name. */
export const resourceSearchQuery = createQuery<Resource[]>(
  async (q) => (await platform.resources.list({ q, limit: 20 })).value,
);

export interface OperationsSnapshot {
  running: Operation[];
  recent: Operation[];
}

export const operationsQuery = createQuery<OperationsSnapshot>(async () => {
  // Open operations are asked for by status: a long-running one can sit
  // behind any number of newer finished ones in the plain recent list.
  const [accepted, running, recent] = await Promise.all([
    platform.operations.list({ status: "Accepted", limit: 50 }),
    platform.operations.list({ status: "Running", limit: 50 }),
    platform.operations.list({ limit: 25 }),
  ]);
  return {
    running: [...running.value, ...accepted.value],
    recent: recent.value.filter(
      (operation) =>
        operation.status !== "Running" && operation.status !== "Accepted",
    ),
  };
});

/** Soft-deleted resources of a group, children included, newest first. */
export const deletedResourcesQuery = createQuery<Resource[]>((group) =>
  platform.groups.allResources(group, { deleted: "true", children: "true" }),
);

/** Activity on a resource and everything beneath it. */
export const resourceActivityQuery = createQuery<ActivityEntry[]>(
  async (id) => {
    const group = id.split("/")[2] ?? "";
    return (
      await platform.groups.activity(group, {
        resourceId: id,
        limit: ACTIVITY_LIMIT,
      })
    ).value;
  },
);

export const secretVersionsQuery = createQuery<SecretVersion[]>((id) =>
  platform.vault.versions(id),
);

/** Key for `childrenQuery`: every resource of one child type in a group. */
export function childrenKey(group: string, type: ResourceType): string {
  return `${group}|${type}`;
}

export const childrenQuery = createQuery<Resource[]>((key) => {
  const [group = "", type] = key.split("|");
  return platform.groups.allResources(group, {
    type: type === undefined ? undefined : resourceTypeOrThrow(type),
  });
});

function resourceTypeOrThrow(value: string): ResourceType {
  if (!isResourceType(value)) throw new Error(`Unknown type ${value}`);
  return value;
}

/** Feeds read this many pages of the largest size: the newest 1000 entries. */
export const FEED_PAGES = 2;
export const FEED_CAP = FEED_PAGES * LIST_LIMIT_MAX;

export const operationsFeedQuery = createQuery<Operation[]>(() =>
  collectAll(
    (cursor) => platform.operations.list({ cursor, limit: LIST_LIMIT_MAX }),
    FEED_PAGES,
  ),
);

export const activityFeedQuery = createQuery<ActivityEntry[]>(() =>
  collectAll(
    (cursor) => platform.activity.list({ cursor, limit: LIST_LIMIT_MAX }),
    FEED_PAGES,
  ),
);

export const deploymentsFeedQuery = createQuery<DeploymentFeedItem[]>(() =>
  collectAll(
    (cursor) => platform.deployments.list({ cursor, limit: LIST_LIMIT_MAX }),
    FEED_PAGES,
  ),
);

/** Key for `siteDeploymentsQuery`: `group|site`. */
export function siteKey(group: string, site: string): string {
  return `${group}|${site}`;
}

export const siteDeploymentsQuery = createQuery<DeploymentFeedItem[]>((key) => {
  const [group = "", site = ""] = key.split("|");
  return collectAll(
    (cursor) =>
      platform.deployments.list({
        group,
        site,
        cursor,
        limit: LIST_LIMIT_MAX,
      }),
    FEED_PAGES,
  );
});

/** Every live resource of a group, children included: what an export holds. */
export const groupExportResourcesQuery = createQuery<Resource[]>((group) =>
  platform.groups.allResources(group, { children: "true" }),
);

/** One deployment in full (phase, error, container), over the deploy API. */
export const deploymentQuery = createQuery<Deployment>((id) =>
  deployApi.deployment(id),
);

/** Picron's last runs of one job, newest first, keyed by the job id. */
export const jobRunsQuery = createQuery<SchedulerRun[]>((id) =>
  schedulerApi.runs(id),
);
