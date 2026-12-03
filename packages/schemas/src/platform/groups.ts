import { z } from "zod";

import {
  etagSchema,
  groupNameSchema,
  PLATFORM_LOCATION,
  platformCallerSchema,
  platformDateTimeSchema,
  platformErrorDetailSchema,
  provisioningStateSchema,
  systemDataSchema,
  tagsSchema,
} from "./common";
import { groupIdSchema, resourceIdSchema } from "./resource-id";

export const resourceGroupSchema = z.object({
  id: groupIdSchema,
  name: groupNameSchema,
  location: z.string().default(PLATFORM_LOCATION),
  tags: tagsSchema,
  provisioningState: provisioningStateSchema,
  etag: etagSchema,
  managedBy: resourceIdSchema.nullable(),
  systemData: systemDataSchema,
});
export type ResourceGroup = z.infer<typeof resourceGroupSchema>;

export const OPERATION_STATUSES = [
  "Accepted",
  "Running",
  "Succeeded",
  "Failed",
  "Canceled",
] as const;
export const operationStatusSchema = z.enum(OPERATION_STATUSES);
export type OperationStatus = z.infer<typeof operationStatusSchema>;

export const operationSchema = z.object({
  id: z.uuid(),
  status: operationStatusSchema,
  action: z.string(),
  /** An id rather than a link: an operation outlives the resource it deleted. */
  target: z.string(),
  group: groupNameSchema.nullable(),
  caller: platformCallerSchema,
  startedAt: platformDateTimeSchema,
  endedAt: platformDateTimeSchema.nullable(),
  error: platformErrorDetailSchema.nullable(),
});
export type Operation = z.infer<typeof operationSchema>;

export const LOCK_LEVELS = ["CanNotDelete", "ReadOnly"] as const;
export const lockLevelSchema = z.enum(LOCK_LEVELS);
export type LockLevel = z.infer<typeof lockLevelSchema>;

/** A group id or a resource id. */
export const scopeSchema = z.union([groupIdSchema, resourceIdSchema]);

export const lockSchema = z.object({
  id: z.uuid(),
  scope: scopeSchema,
  level: lockLevelSchema,
  notes: z.string().nullable(),
  systemData: systemDataSchema,
});
export type Lock = z.infer<typeof lockSchema>;

export const ROLES = [
  "Owner",
  "Contributor",
  "Reader",
  "Vault Secrets User",
] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const PRINCIPAL_TYPES = [
  "user",
  "servicePrincipal",
  "managedIdentity",
] as const;
export const principalTypeSchema = z.enum(PRINCIPAL_TYPES);

export const roleAssignmentSchema = z.object({
  id: z.uuid(),
  scope: scopeSchema,
  role: roleSchema,
  principalType: principalTypeSchema,
  principalId: z.string(),
  systemData: systemDataSchema,
});
export type RoleAssignment = z.infer<typeof roleAssignmentSchema>;

export const activityEntrySchema = z.object({
  id: z.uuid(),
  ts: platformDateTimeSchema,
  caller: platformCallerSchema,
  action: z.string(),
  resourceId: z.string().nullable(),
  group: groupNameSchema.nullable(),
  beforeEtag: etagSchema.nullable(),
  afterEtag: etagSchema.nullable(),
  operationId: z.uuid().nullable(),
});
export type ActivityEntry = z.infer<typeof activityEntrySchema>;
