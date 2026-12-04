import { z } from "zod";

import { groupNameSchema, listQuerySchema, resourceNameSchema } from "./common";
import { RESOURCE_PROVIDERS, resourceTypeSchema } from "./resource-id";

export const groupParamsSchema = z.object({ group: groupNameSchema });

export const resourceParamsSchema = groupParamsSchema.extend({
  provider: z.enum(RESOURCE_PROVIDERS),
  type: z.string().min(1),
  name: resourceNameSchema,
});

export const childResourceParamsSchema = resourceParamsSchema.extend({
  childType: z.string().min(1),
  childName: z.string().min(1),
});

/**
 * Top-level resources only unless `children` is set or `type` names a child
 * type: a group's resource count is its sites and databases, not its domains.
 */
export const resourceListQuerySchema = listQuerySchema.extend({
  type: resourceTypeSchema.optional(),
  children: z.enum(["true", "false"]).default("false"),
  /** Soft-deleted resources awaiting recovery or purge, instead of live ones. */
  deleted: z.enum(["true", "false"]).default("false"),
});
export type ResourceListQuery = z.infer<typeof resourceListQuerySchema>;
