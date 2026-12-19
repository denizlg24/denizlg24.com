import {
  rawRequest,
  requestData,
  SLOW_TIMEOUT_MS,
} from "@repo/cloud-ui/api-client";
import {
  type CompleteSignupInput,
  type CompleteSignupResult,
  type CreateMongoCollectionInput,
  type CreateMongoIndexInput,
  type CreatePgTableInput,
  completeSignupResultSchema,
  type FindMongoDocumentsInput,
  type ForgePreviewShare,
  forgePreviewShareSchema,
  type LargestFile,
  largestFileSchema,
  type MongoCollection,
  type MongoDatabase,
  type MongoFindResult,
  type MongoIndex,
  mongoCollectionSchema,
  mongoDatabaseSchema,
  mongoFindResultSchema,
  mongoIndexSchema,
  type PgDatabase,
  type PgQueryResult,
  type PgSchema,
  type PgTable,
  type PgTableDetail,
  pgDatabaseSchema,
  pgQueryResultSchema,
  pgSchemaSchema,
  pgTableDetailSchema,
  pgTableSchema,
  type S3BucketUsage,
  type SafeUser,
  type ShareExpiresIn,
  type StorageStats,
  type StorageTypeBreakdown,
  s3BucketUsageSchema,
  safeUserSchema,
  storageStatsSchema,
  storageTypeBreakdownSchema,
  type UserStorageStat,
  userStorageStatSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";

export type { Paginated } from "@repo/cloud-ui/api-client";
export {
  ApiError,
  errorMessage,
  isApiError,
  isUnreachable,
} from "@repo/cloud-ui/api-error";
export {
  type DeployApplyEnvReport,
  deployApplyEnvReportSchema,
} from "@repo/cloud-ui/deploy/api";

const healthzSchema = z.object({ status: z.string(), version: z.string() });

export const api = {
  me: (): Promise<SafeUser> => requestData(safeUserSchema, "/api/me"),

  previews: {
    /** A token that lets anyone browse a ready preview until it expires. */
    share: (
      deploymentId: string,
      expiresIn: ShareExpiresIn,
    ): Promise<ForgePreviewShare> =>
      requestData(
        forgePreviewShareSchema,
        `/api/forge/deployments/${encodeURIComponent(deploymentId)}/share`,
        { method: "POST", body: { expiresIn } },
      ),
  },

  completeSignup: (input: CompleteSignupInput): Promise<CompleteSignupResult> =>
    requestData(completeSignupResultSchema, "/api/auth/complete-signup", {
      method: "POST",
      body: input,
    }),

  healthz: (): Promise<{ status: string; version: string }> =>
    rawRequest("/healthz").then((payload) => healthzSchema.parse(payload)),

  storageAnalytics: {
    stats: (): Promise<StorageStats> =>
      requestData(storageStatsSchema, "/api/ops/storage/stats"),
    largestFiles: (limit?: number): Promise<LargestFile[]> =>
      requestData(
        z.array(largestFileSchema),
        "/api/ops/storage/largest-files",
        { query: { limit } },
      ),
    byUser: (): Promise<UserStorageStat[]> =>
      requestData(z.array(userStorageStatSchema), "/api/ops/storage/by-user"),
    byType: (limit?: number): Promise<StorageTypeBreakdown[]> =>
      requestData(
        z.array(storageTypeBreakdownSchema),
        "/api/ops/storage/by-type",
        { query: { limit } },
      ),
    s3Usage: (): Promise<S3BucketUsage[]> =>
      requestData(z.array(s3BucketUsageSchema), "/api/ops/storage/s3-usage"),
  },

  pg: {
    databases: (): Promise<PgDatabase[]> =>
      requestData(z.array(pgDatabaseSchema), "/api/db/postgres/databases"),
    schemas: (database: string): Promise<PgSchema[]> =>
      requestData(
        z.array(pgSchemaSchema),
        `/api/db/postgres/databases/${encodeURIComponent(database)}/schemas`,
      ),
    tables: (database: string, schema?: string): Promise<PgTable[]> =>
      requestData(
        z.array(pgTableSchema),
        `/api/db/postgres/databases/${encodeURIComponent(database)}/tables`,
        { query: { schema } },
      ),
    tableDetail: (
      database: string,
      table: string,
      schema?: string,
    ): Promise<PgTableDetail> =>
      requestData(
        pgTableDetailSchema,
        `/api/db/postgres/databases/${encodeURIComponent(database)}/tables/${encodeURIComponent(table)}`,
        { query: { schema } },
      ),
    createTable: (
      database: string,
      input: CreatePgTableInput & { schema?: string },
    ): Promise<unknown> =>
      requestData(
        z.unknown(),
        `/api/db/postgres/databases/${encodeURIComponent(database)}/tables`,
        { method: "POST", body: input },
      ),
    dropTable: (
      database: string,
      table: string,
      schema?: string,
    ): Promise<unknown> =>
      requestData(
        z.unknown(),
        `/api/db/postgres/databases/${encodeURIComponent(database)}/tables/${encodeURIComponent(table)}`,
        { method: "DELETE", query: { schema } },
      ),
    query: (database: string, sql: string): Promise<PgQueryResult> =>
      requestData(
        pgQueryResultSchema,
        `/api/db/postgres/databases/${encodeURIComponent(database)}/query`,
        { method: "POST", body: { sql }, timeoutMs: SLOW_TIMEOUT_MS },
      ),
  },

  mongo: {
    databases: (): Promise<MongoDatabase[]> =>
      requestData(z.array(mongoDatabaseSchema), "/api/db/mongodb/databases"),
    collections: (database: string): Promise<MongoCollection[]> =>
      requestData(
        z.array(mongoCollectionSchema),
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections`,
      ),
    createCollection: (
      database: string,
      input: CreateMongoCollectionInput,
    ): Promise<{ name: string }> =>
      requestData(
        z.object({ name: z.string() }),
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections`,
        { method: "POST", body: input },
      ),
    dropCollection: (database: string, collection: string): Promise<unknown> =>
      requestData(
        z.unknown(),
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections/${encodeURIComponent(collection)}`,
        { method: "DELETE" },
      ),
    indexes: (database: string, collection: string): Promise<MongoIndex[]> =>
      requestData(
        z.array(mongoIndexSchema),
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections/${encodeURIComponent(collection)}/indexes`,
      ),
    createIndex: (
      database: string,
      collection: string,
      input: CreateMongoIndexInput,
    ): Promise<{ name: string }> =>
      requestData(
        z.object({ name: z.string() }),
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections/${encodeURIComponent(collection)}/indexes`,
        { method: "POST", body: input },
      ),
    dropIndex: (
      database: string,
      collection: string,
      index: string,
    ): Promise<unknown> =>
      requestData(
        z.unknown(),
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections/${encodeURIComponent(collection)}/indexes/${encodeURIComponent(index)}`,
        { method: "DELETE" },
      ),
    sample: (
      database: string,
      collection: string,
    ): Promise<Record<string, unknown>[]> =>
      requestData(
        z.array(z.record(z.string(), z.unknown())),
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections/${encodeURIComponent(collection)}/sample`,
      ),
    find: (
      database: string,
      collection: string,
      input: FindMongoDocumentsInput,
    ): Promise<MongoFindResult> =>
      requestData(
        mongoFindResultSchema,
        `/api/db/mongodb/databases/${encodeURIComponent(database)}/collections/${encodeURIComponent(collection)}/find`,
        { method: "POST", body: input, timeoutMs: SLOW_TIMEOUT_MS },
      ),
  },
};
