import { z } from "zod";

export const FORGE_HEALTH_SERVICE = "forge-health";

export const forgeHealthCheckStatusSchema = z.enum([
  "ok",
  "slow",
  "degraded",
  "down",
]);
export type ForgeHealthCheckStatus = z.infer<
  typeof forgeHealthCheckStatusSchema
>;

export const forgeHealthStatusSchema = z.enum([
  "starting",
  "ok",
  "degraded",
  "down",
]);
export type ForgeHealthStatus = z.infer<typeof forgeHealthStatusSchema>;

export const forgeHealthCheckSchema = z.object({
  status: forgeHealthCheckStatusSchema,
  latencyMs: z.number().nonnegative().nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  lastOkAt: z.iso.datetime().nullable(),
  message: z.string().nullable(),
});
export type ForgeHealthCheck = z.infer<typeof forgeHealthCheckSchema>;

/** `full` is null on kernels that do not report it for the resource (cpu). */
export const forgeHostPressureAverageSchema = z.object({
  some: z.number().nonnegative(),
  full: z.number().nonnegative().nullable(),
});
export type ForgeHostPressureAverage = z.infer<
  typeof forgeHostPressureAverageSchema
>;

export const forgeHostPressureSchema = z.object({
  cpu: forgeHostPressureAverageSchema.nullable(),
  memory: forgeHostPressureAverageSchema.nullable(),
  io: forgeHostPressureAverageSchema.nullable(),
});
export type ForgeHostPressure = z.infer<typeof forgeHostPressureSchema>;

export const forgeHostMemorySchema = z.object({
  totalMb: z.number().int().nonnegative(),
  availableMb: z.number().int().nonnegative(),
});
export type ForgeHostMemory = z.infer<typeof forgeHostMemorySchema>;

export const forgeHostLoadSchema = z.object({
  one: z.number().nonnegative(),
  five: z.number().nonnegative(),
  fifteen: z.number().nonnegative(),
});
export type ForgeHostLoad = z.infer<typeof forgeHostLoadSchema>;

export const forgeHealthSchema = z.object({
  service: z.literal(FORGE_HEALTH_SERVICE),
  status: forgeHealthStatusSchema,
  sampledAt: z.iso.datetime().nullable(),
  ageMs: z.number().nonnegative().nullable(),
  overruns: z.number().int().nonnegative(),
  pressure: forgeHostPressureSchema.nullable(),
  memory: forgeHostMemorySchema.nullable(),
  load: forgeHostLoadSchema.nullable(),
  checks: z.object({
    docker: forgeHealthCheckSchema,
    agent: forgeHealthCheckSchema,
    edge: forgeHealthCheckSchema.optional(),
    tunnel: forgeHealthCheckSchema.optional(),
  }),
});
export type ForgeHealth = z.infer<typeof forgeHealthSchema>;

export const FORGE_HEALTH_AREAS = [
  "host",
  "edge",
  "postgres",
  "mongo",
  "redis",
  "meili",
  "s3",
  "storage",
  "control",
  "scheduler",
  "sites",
] as const;
export const forgeHealthAreaSchema = z.enum(FORGE_HEALTH_AREAS);
export type ForgeHealthArea = z.infer<typeof forgeHealthAreaSchema>;

/** `sampledAt` is per check because each area runs on its own interval. */
export const forgeHealthSnapshotCheckSchema = forgeHealthCheckSchema.extend({
  sampledAt: z.iso.datetime().nullable(),
});
export type ForgeHealthSnapshotCheck = z.infer<
  typeof forgeHealthSnapshotCheckSchema
>;

export const FORGE_HEALTH_SITE_SEPARATOR = "#";

/**
 * `GET /v1/snapshot`. The top-level fields are `/healthz`'s (overall status,
 * pressure, memory, load); `areas` carries every check by area and then check
 * name. Site checks are named `<hostname>#container` and `<hostname>#edge`.
 */
export const forgeHealthSnapshotSchema = forgeHealthSchema
  .omit({ checks: true })
  .extend({
    // Keyed by string, not by `FORGE_HEALTH_AREAS`: an area a newer sentinel
    // adds must not make an older reader refuse the whole snapshot.
    areas: z.record(
      z.string(),
      z.record(z.string(), forgeHealthSnapshotCheckSchema),
    ),
  });
export type ForgeHealthSnapshot = z.infer<typeof forgeHealthSnapshotSchema>;

/** One production slot, as the control plane tells the sentinel to probe it. */
export const forgeHealthSiteSchema = z.object({
  /** Stable check identifier; absent from lists written before it existed. */
  name: z.string().min(1).optional(),
  /** The `Host` the edge probe sends. */
  hostname: z.string().min(1),
  healthPath: z.string().startsWith("/"),
  /** The full URL the sentinel probes: loopback port plus `healthPath`. */
  containerUrl: z.url(),
});
export type ForgeHealthSite = z.infer<typeof forgeHealthSiteSchema>;

export const forgeHealthSiteListSchema = z.object({
  sites: z.array(forgeHealthSiteSchema),
});
export type ForgeHealthSiteList = z.infer<typeof forgeHealthSiteListSchema>;

export const forgeHealthSnapshotReadSchema = z.object({
  configured: z.boolean(),
  snapshot: forgeHealthSnapshotSchema.nullable(),
  error: z.string().nullable(),
  readAt: z.iso.datetime(),
});
export type ForgeHealthSnapshotRead = z.infer<
  typeof forgeHealthSnapshotReadSchema
>;
