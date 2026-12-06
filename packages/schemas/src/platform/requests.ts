import { z } from "zod";

import {
  groupNameSchema,
  listQuerySchema,
  provisioningStateSchema,
  resourceNameSchema,
} from "./common";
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

/**
 * Resources across every group, newest write first. Top-level only unless
 * `type` names a child type, like the per-group list.
 */
export const allResourcesQuerySchema = listQuerySchema.extend({
  type: resourceTypeSchema.optional(),
  provisioningState: provisioningStateSchema.optional(),
  /** `key` matches any value; `key=value` matches exactly. */
  tag: z.string().min(1).max(320).optional(),
  /** Case-insensitive substring of the resource name. */
  q: z.string().min(1).max(253).optional(),
});
export type AllResourcesQuery = z.infer<typeof allResourcesQuerySchema>;
