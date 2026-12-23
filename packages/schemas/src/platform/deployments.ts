import { z } from "zod";

import {
  deploymentKindSchema,
  deploymentPhaseSchema,
  deploymentStatusSchema,
} from "../cloud/deploy";
import {
  groupNameSchema,
  listQuerySchema,
  platformDateTimeSchema,
  resourceNameSchema,
} from "./common";
import { resourceIdSchema } from "./resource-id";

export const DEPLOYMENT_FAILURE_CODES = [
  "health_check_failed",
  "container_exited",
  "out_of_memory",
  "target_missing",
  "agent_lost",
  "cancelled",
  "superseded",
  "deployment_failed",
] as const;
export const deploymentFailureCodeSchema = z.enum(DEPLOYMENT_FAILURE_CODES);
export type DeploymentFailureCode = z.infer<typeof deploymentFailureCodeSchema>;

/**
 * Why a run ended without serving. `message` is fixed text per code: the stored
 * error can quote build output and environment values, so it never leaves.
 */
export const deploymentFailureSchema = z.object({
  code: deploymentFailureCodeSchema,
  message: z.string(),
});
export type DeploymentFailure = z.infer<typeof deploymentFailureSchema>;

/**
 * One deploy run, joined to the site that owns it. Deployments are history in
 * Forge's own table rather than registry rows, so this is a read-only feed,
 * not a resource.
 */
export const deploymentFeedItemSchema = z.object({
  id: z.uuid(),
  siteId: resourceIdSchema,
  site: resourceNameSchema,
  group: groupNameSchema,
  kind: deploymentKindSchema,
  status: deploymentStatusSchema,
  phase: deploymentPhaseSchema.nullable(),
  /** Whether `status` is final, so a poller can stop. */
  terminal: z.boolean(),
  failure: deploymentFailureSchema.nullable(),
  gitRef: z.string(),
  gitSha: z.string(),
  gitMessage: z.string().nullable(),
  hostname: z.string(),
  createdAt: platformDateTimeSchema,
  startedAt: platformDateTimeSchema.nullable(),
  readyAt: platformDateTimeSchema.nullable(),
  buildDurationMs: z.number().int().nullable(),
  /** Whether a captured screenshot is stored; the image is served by the site's screenshot routes. */
  screenshot: z.boolean(),
});
export type DeploymentFeedItem = z.infer<typeof deploymentFeedItemSchema>;

/** Newest first; `site` needs `group`, since site names repeat across groups. */
export const deploymentFeedQuerySchema = listQuerySchema.extend({
  group: groupNameSchema.optional(),
  site: resourceNameSchema.optional(),
  status: deploymentStatusSchema.optional(),
});
export type DeploymentFeedQuery = z.infer<typeof deploymentFeedQuerySchema>;

export const deploymentParamsSchema = z.object({ deploymentId: z.uuid() });
