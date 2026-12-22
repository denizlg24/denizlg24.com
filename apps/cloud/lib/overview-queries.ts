import { isApiError } from "@repo/cloud-ui/api-error";
import { deployApi } from "@repo/cloud-ui/deploy/api";
import {
  type Resource as BackingResource,
  type DeployCapacity,
  type MongoDatabase,
  type PgDatabase,
  resourceKindSchema,
  type S3BucketUsage,
} from "@repo/schemas/cloud";
import {
  type DeploymentFeedItem,
  LIST_LIMIT_MAX,
} from "@repo/schemas/platform";
import { api } from "./api";
import { platform } from "./platform";
import { createQuery } from "./platform-store";
import { icons, screenshots } from "./product-api";

/**
 * Reads the product overviews add on top of the registry: screenshots as
 * object URLs, the legacy resources a registry row is backed by, and engine
 * sizes. Nothing here reveals a credential; that stays a click.
 */

async function objectUrl(load: () => Promise<Blob>): Promise<string | null> {
  try {
    return URL.createObjectURL(await load());
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}

function revokeObjectUrl(url: string | null): void {
  if (url !== null) URL.revokeObjectURL(url);
}

const BLOB_LIFECYCLE = { dispose: revokeObjectUrl };

/** The subject an icon key is for: every hash of it supersedes the last. */
function iconSubject(key: string): string {
  return key.split("|")[0] ?? "";
}

const ICON_LIFECYCLE = { ...BLOB_LIFECYCLE, group: iconSubject };

/** Key: the site id. The current production capture; null when none exists. */
export const siteScreenshotQuery = createQuery<string | null>(
  (siteId) => objectUrl(() => screenshots.site(siteId)),
  BLOB_LIFECYCLE,
);

export function deploymentShotKey(siteId: string, deploymentId: string) {
  return `${siteId}|${deploymentId}`;
}

/** Key: `deploymentShotKey`. Captures are immutable, so one read per session. */
export const deploymentScreenshotQuery = createQuery<string | null>(
  (key) => {
    const [siteId = "", deploymentId = ""] = key.split("|");
    return objectUrl(() => screenshots.deployment(siteId, deploymentId));
  },
  { ...BLOB_LIFECYCLE, evictUnused: true },
);

export function iconKey(subject: string, hash: string) {
  return `${subject}|${hash}`;
}

/** Key: `iconKey(group, hash)`. The hash changes with the icon, so a stale object URL is never reused. */
export const groupIconQuery = createQuery<string | null>(
  (key) =>
    objectUrl(() => {
      const [group = "", hash = ""] = key.split("|");
      return icons.group(group, hash);
    }),
  ICON_LIFECYCLE,
);

/** Key: `iconKey(siteId, hash)`. */
export const siteIconQuery = createQuery<string | null>(
  (key) =>
    objectUrl(() => {
      const [siteId = "", hash = ""] = key.split("|");
      return icons.site(siteId, hash);
    }),
  ICON_LIFECYCLE,
);

/** Key: a legacy resource kind. Every legacy resource of that kind. */
export const backingResourcesQuery = createQuery<BackingResource[]>((kind) =>
  deployApi.resources({ kind: resourceKindSchema.parse(kind) }),
);

/** Key: `ALL`. Reservations committed on the Forge host against what it can offer. */
export const deployCapacityQuery = createQuery<DeployCapacity>(() =>
  deployApi.capacity(),
);

export const pgDatabasesQuery = createQuery<PgDatabase[]>(() =>
  api.pg.databases(),
);

export const mongoDatabasesQuery = createQuery<MongoDatabase[]>(() =>
  api.mongo.databases(),
);

export const bucketUsageQuery = createQuery<S3BucketUsage[]>(() =>
  api.storageAnalytics.s3Usage(),
);

/** Key: a group. Its newest deployments across every site, one page. */
export const groupDeploymentsQuery = createQuery<DeploymentFeedItem[]>(
  async (group) =>
    (await platform.deployments.list({ group, limit: LIST_LIMIT_MAX })).value,
);
