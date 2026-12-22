import type {
  MongoDatabase,
  OpsOverview,
  PgDatabase,
  S3BucketUsage,
} from "@repo/schemas/cloud";
import type { EngineId } from "./engines";

export interface EngineSummary {
  /** Connections in use against the engine's ceiling, when it has one. */
  connections: { used: number; max: number | null } | null;
  /** Bytes the engine holds. */
  dataBytes: number | null;
  /** Databases, collections' parents or buckets, whatever the engine calls them. */
  containers: { count: number; noun: string } | null;
  /** One more fact worth a column. */
  note: string | null;
}

export function summarizeEngine(
  id: EngineId,
  input: {
    platform: OpsOverview | null;
    pg: readonly PgDatabase[] | null;
    mongo: readonly MongoDatabase[] | null;
    buckets: readonly S3BucketUsage[] | null;
  },
): EngineSummary {
  const stats = input.platform?.databases;
  switch (id) {
    case "postgres":
      return {
        connections: stats?.postgres
          ? {
              used: stats.postgres.connections,
              max: stats.postgres.maxConnections,
            }
          : null,
        dataBytes: input.pg
          ? input.pg.reduce((sum, database) => sum + database.sizeBytes, 0)
          : null,
        containers: input.pg
          ? { count: input.pg.length, noun: "databases" }
          : null,
        note:
          stats?.postgres && stats.postgres.idleInTransaction > 0
            ? `${stats.postgres.idleInTransaction} idle in transaction`
            : null,
      };
    case "mongodb":
      return {
        connections: stats?.mongodb
          ? {
              used: stats.mongodb.current,
              max: stats.mongodb.current + stats.mongodb.available,
            }
          : null,
        dataBytes: input.mongo
          ? input.mongo.reduce((sum, database) => sum + database.sizeBytes, 0)
          : null,
        containers: input.mongo
          ? { count: input.mongo.length, noun: "databases" }
          : null,
        note:
          stats?.mongodb &&
          stats.mongodb.queuedReaders + stats.mongodb.queuedWriters > 0
            ? `${stats.mongodb.queuedReaders + stats.mongodb.queuedWriters} queued`
            : null,
      };
    case "redis":
      return {
        connections: stats?.redis
          ? { used: stats.redis.connectedClients, max: null }
          : null,
        dataBytes: stats?.redis ? stats.redis.usedMemoryBytes : null,
        containers: null,
        note:
          stats?.redis && stats.redis.blockedClients > 0
            ? `${stats.redis.blockedClients} blocked`
            : null,
      };
    case "s3":
      return {
        connections: null,
        dataBytes: input.buckets
          ? input.buckets.reduce(
              (sum, bucket) => sum + bucket.totalSizeBytes,
              0,
            )
          : null,
        containers: input.buckets
          ? { count: input.buckets.length, noun: "buckets" }
          : null,
        note: input.buckets
          ? `${input.buckets.reduce((sum, bucket) => sum + bucket.objectCount, 0).toLocaleString()} objects`
          : null,
      };
    case "meilisearch":
      return {
        connections: null,
        dataBytes: null,
        containers: null,
        note: null,
      };
  }
}
