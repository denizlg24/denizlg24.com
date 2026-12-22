import { z } from "zod";

import { deploymentKindSchema, deploymentStatusSchema } from "../cloud/deploy";
import {
  groupNameSchema,
  listQuerySchema,
  platformDateTimeSchema,
  resourceNameSchema,
} from "./common";
import { resourceIdSchema } from "./resource-id";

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
