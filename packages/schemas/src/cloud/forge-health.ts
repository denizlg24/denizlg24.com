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
