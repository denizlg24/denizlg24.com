import {
  API_BASE_URL,
  rawRequest,
  requestData,
  SLOW_TIMEOUT_MS,
} from "@repo/cloud-ui/api-client";
import { toApiError, toTransportError } from "@repo/cloud-ui/api-error";
import {
  type CompleteSignupInput,
  type CompleteSignupResult,
  type ContainerSnapshot,
  completeSignupResultSchema,
  containerSnapshotSchema,
  type ForgeHealthSnapshotRead,
  type ForgeOverview,
  forgeHealthSnapshotReadSchema,
  forgeOverviewSchema,
  type LargestFile,
  largestFileSchema,
  type MetricsResponse,
  type MongoCollection,
  type MongoDatabase,
  type MongoFindResult,
  metricsResponseSchema,
  mongoCollectionSchema,
  mongoDatabaseSchema,
  mongoFindResultSchema,
  type OpsHealth,
  type OpsOverview,
  opsHealthSchema,
  opsOverviewSchema,
  type PgDatabase,
  type PgQueryResult,
  type PgTable,
  type PgTableDetail,
  pgDatabaseSchema,
  pgQueryResultSchema,
  pgTableDetailSchema,
  pgTableSchema,
  type S3BucketUsage,
  type SafeUser,
  type StorageStats,
  type StorageTypeBreakdown,
  s3BucketUsageSchema,
  safeUserSchema,
  storageStatsSchema,
  storageTypeBreakdownSchema,
  type TieringConfigPatch,
  type TieringSettings,
  tieringSettingsSchema,
  type UserStorageStat,
  userStorageStatSchema,
} from "@repo/schemas/cloud";
import {
  type DeploymentFeedItem,
  deploymentFeedItemSchema,
} from "@repo/schemas/platform";
import { z } from "zod";

export {
  ApiError,
  errorMessage,
  isApiError,
  isUnreachable,
} from "@repo/cloud-ui/api-error";

/**
 * Reads a server-sent event stream until it ends or `signal` aborts, handing
 * each `data` payload of a `log` event to `onLine`.
 */
export async function streamLog(
  route: string,
  onLine: (line: string) => void,
  signal: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(new URL(route, API_BASE_URL), {
      credentials: "include",
      signal,
    });
  } catch (error) {
    throw toTransportError(error);
  }
  if (!response.ok) throw await toApiError(response);
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  while (true) {
    const { done, value } = await reader.read();
    pending += done
      ? decoder.decode()
      : decoder.decode(value, { stream: true });
    let boundary = pending.indexOf("\n\n");
    while (boundary >= 0) {
      const event = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      const lines = event.split("\n");
      const name = lines
        .find((line) => line.startsWith("event:"))
        ?.slice(6)
        .trim();
      const data = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (name === "end") return;
      if (name === undefined || name === "log") onLine(data);
      boundary = pending.indexOf("\n\n");
    }
    if (done) return;
  }
}

const path = (...segments: string[]) =>
  segments.map((segment) => encodeURIComponent(segment)).join("/");

export const api = {
  me: (): Promise<SafeUser> => requestData(safeUserSchema, "/api/me"),
  completeSignup: (input: CompleteSignupInput): Promise<CompleteSignupResult> =>
    requestData(completeSignupResultSchema, "/api/auth/complete-signup", {
      method: "POST",
      body: input,
    }),

  host: {
    /** The host agent's snapshot: host, app containers, images. */
    agent: (): Promise<ForgeOverview> =>
      requestData(forgeOverviewSchema, "/api/forge/overview"),
    /** The control plane's view: engines, connections, its own containers. */
    platform: (): Promise<OpsOverview> =>
      requestData(opsOverviewSchema, "/api/ops/overview"),
    history: (query: {
      series: string[];
      from: string;
      to: string;
      step: number;
    }): Promise<MetricsResponse> =>
      requestData(metricsResponseSchema, "/api/forge/metrics", {
        query: { ...query, series: query.series.join(",") },
      }),
  },

  health: {
    checks: (): Promise<OpsHealth> =>
      requestData(opsHealthSchema, "/api/ops/health"),
    snapshot: (): Promise<ForgeHealthSnapshotRead> =>
      requestData(forgeHealthSnapshotReadSchema, "/api/ops/health/snapshot"),
  },

  containers: {
    platform: (): Promise<ContainerSnapshot[]> =>
      requestData(z.array(containerSnapshotSchema), "/api/ops/containers"),
    restartPlatform: (id: string): Promise<unknown> =>
      rawRequest(`/api/ops/containers/${path(id)}/restart`, {
        method: "POST",
      }),
    logs: (
      id: string,
      onLine: (line: string) => void,
      signal: AbortSignal,
    ): Promise<void> =>
      streamLog(`/api/forge/containers/${path(id)}/logs`, onLine, signal),
    restartDeployment: (deploymentId: string): Promise<unknown> =>
      rawRequest(`/api/forge/deployments/${path(deploymentId)}/restart`, {
        method: "POST",
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
  },

  postgres: {
    databases: (): Promise<PgDatabase[]> =>
      requestData(z.array(pgDatabaseSchema), "/api/db/postgres/databases"),
    tables: (database: string, schema = "public"): Promise<PgTable[]> =>
      requestData(
        z.array(pgTableSchema),
        `/api/db/postgres/databases/${path(database)}/tables`,
        { query: { schema } },
      ),
    table: (
      database: string,
      table: string,
      schema = "public",
    ): Promise<PgTableDetail> =>
      requestData(
        pgTableDetailSchema,
        `/api/db/postgres/databases/${path(database, "tables", table)}`,
        { query: { schema } },
      ),
    query: (database: string, sql: string): Promise<PgQueryResult> =>
      requestData(
        pgQueryResultSchema,
        `/api/db/postgres/databases/${path(database)}/query`,
        { method: "POST", body: { sql }, timeoutMs: SLOW_TIMEOUT_MS },
      ),
  },

  mongo: {
    databases: (): Promise<MongoDatabase[]> =>
      requestData(z.array(mongoDatabaseSchema), "/api/db/mongodb/databases"),
    collections: (database: string): Promise<MongoCollection[]> =>
      requestData(
        z.array(mongoCollectionSchema),
        `/api/db/mongodb/databases/${path(database)}/collections`,
      ),
    find: (
      database: string,
      collection: string,
      input: { filter?: string; sort?: string; limit: number; skip: number },
    ): Promise<MongoFindResult> =>
      requestData(
        mongoFindResultSchema,
        `/api/db/mongodb/databases/${path(database, "collections", collection)}/find`,
        { method: "POST", body: input, timeoutMs: SLOW_TIMEOUT_MS },
      ),
  },

  storage: {
    stats: (): Promise<StorageStats> =>
      requestData(storageStatsSchema, "/api/ops/storage/stats"),
    byType: (limit = 100): Promise<StorageTypeBreakdown[]> =>
      requestData(
        z.array(storageTypeBreakdownSchema),
        "/api/ops/storage/by-type",
        { query: { limit } },
      ),
    byUser: (): Promise<UserStorageStat[]> =>
      requestData(z.array(userStorageStatSchema), "/api/ops/storage/by-user"),
    largestFiles: (limit = 100): Promise<LargestFile[]> =>
      requestData(
        z.array(largestFileSchema),
        "/api/ops/storage/largest-files",
        { query: { limit } },
      ),
    buckets: (): Promise<S3BucketUsage[]> =>
      requestData(z.array(s3BucketUsageSchema), "/api/ops/storage/s3-usage"),
    tiering: (): Promise<TieringSettings> =>
      requestData(tieringSettingsSchema, "/api/ops/storage/tiering"),
    updateTiering: (patch: TieringConfigPatch): Promise<TieringSettings> =>
      requestData(tieringSettingsSchema, "/api/ops/storage/tiering", {
        method: "PATCH",
        body: patch,
      }),
  },

  /** A deployment's group and site, to send an old Forge link to Cloud. */
  deployment: async (id: string): Promise<DeploymentFeedItem> =>
    deploymentFeedItemSchema.parse(
      await rawRequest(`/platform/v1/deployments/${path(id)}`),
    ),
};
