import { z } from "zod";

import {
  environmentNameSchema,
  MAX_MEMORY_MB,
  MIN_MEMORY_MB,
} from "../cloud/deploy";
import {
  groupNameSchema,
  listQuerySchema,
  platformCallerSchema,
  platformDateTimeSchema,
  platformErrorDetailSchema,
  tagsSchema,
} from "./common";
import {
  lockLevelSchema,
  operationSchema,
  operationStatusSchema,
} from "./groups";
import {
  childResourceParamsSchema,
  groupParamsSchema,
  resourceParamsSchema,
} from "./requests";
import { resourceIdSchema, resourceTypeSchema } from "./resource-id";
import { resourceSchema, settingsProperties } from "./resource-types";

/** How long a soft-deleted database stays recoverable before it may be purged. */
export const SOFT_DELETE_RETENTION_DAYS = 14;

export const OPERATION_LOCATION_HEADER = "Operation-Location";
export const OPERATION_RETRY_AFTER_SECONDS = 2;

/**
 * Properties are provider-specific JSON; each provider parses them against its
 * own schema, so the envelope only guarantees they are an object. `unknown`
 * rather than `z.json()`: the recursive JSON schema makes the OpenAPI
 * generator emit dangling shared definitions.
 */
export const propertiesInputSchema = z.record(z.string(), z.unknown());
export type PropertiesInput = z.infer<typeof propertiesInputSchema>;

/**
 * PUT and PATCH both replace tags when sent and shallow-merge properties over
 * the current ones. No `.partial()`: zod 4 would apply property defaults to
 * omitted fields.
 */
export const putResourceRequestSchema = z.object({
  tags: tagsSchema.optional(),
  properties: propertiesInputSchema.optional(),
  /**
   * Write-only, and only on the PUT that creates a site: the site's settings
   * document, stored before its first deployment is queued so the first build
   * has its environment. Refused on every other write; settings are their own
   * resource once the site exists.
   */
  settings: settingsProperties.optional(),
});
export type SettingsInput = z.infer<typeof settingsProperties>;
export type PutResourceRequest = z.infer<typeof putResourceRequestSchema>;

export const patchResourceRequestSchema = putResourceRequestSchema;
export type PatchResourceRequest = PutResourceRequest;

/**
 * Two ways to name what to deploy, never both.
 *
 * `ref` is a branch, tag or commit, the production branch when omitted; which
 * slot it builds follows the branch rules, so anything that is not a routed
 * branch (a commit included) is a preview.
 *
 * `sha` is a full commit id that must be on the production branch, and always
 * deploys to production. A production deployment of it that is still in flight
 * is returned instead of queueing another; `reuseLive` extends that to the one
 * already serving, and `force` always queues. `force` and `reuseLive` mean
 * nothing without `sha`.
 */
export const deploySiteRequestSchema = z
  .object({
    ref: z.string().min(1).max(255).optional(),
    sha: z
      .string()
      .toLowerCase()
      .regex(/^[0-9a-f]{40}$/, "sha must be a full 40 character commit id")
      .optional(),
    force: z.boolean().optional(),
    reuseLive: z.boolean().optional(),
    /** Deploys into this environment of the site; production when absent. */
    environment: environmentNameSchema.optional(),
    /**
     * Runs the image this isolated environment built from `sha` in production
     * instead of building it again. Fails rather than build when it cannot.
     */
    promoteFrom: environmentNameSchema.optional(),
  })
  .refine((body) => body.ref === undefined || body.sha === undefined, {
    message: "Send ref or sha, not both",
    path: ["sha"],
  })
  .refine((body) => body.environment === undefined || body.sha !== undefined, {
    message: "Deploying into an environment needs a sha",
    path: ["environment"],
  })
  .refine(
    (body) =>
      body.promoteFrom === undefined ||
      (body.sha !== undefined && body.environment === undefined),
    {
      message: "Promoting needs a sha and goes to production",
      path: ["promoteFrom"],
    },
  );
export type DeploySiteRequest = z.infer<typeof deploySiteRequestSchema>;

export const siteEnvironmentParamsSchema = resourceParamsSchema.extend({
  environment: environmentNameSchema,
});

/**
 * An isolated environment reads nothing but what is scoped to it by name: not
 * the `default` settings, nor variables scoped to every deployment. Null
 * memory inherits the site's.
 */
export const siteEnvironmentSchema = z.object({
  name: environmentNameSchema,
  hostname: z.string(),
  url: z.string(),
  isolated: z.boolean(),
  memoryReservationMb: z.number().int().nullable(),
  memoryLimitMb: z.number().int().nullable(),
  paused: z.boolean(),
});
export type SiteEnvironment = z.infer<typeof siteEnvironmentSchema>;

const environmentMemorySchema = z
  .number()
  .int()
  .min(MIN_MEMORY_MB)
  .max(MAX_MEMORY_MB)
  .nullable()
  .default(null);

/** Creates or replaces. Always isolated; no branch deploys into it. */
export const putSiteEnvironmentRequestSchema = z
  .object({
    memoryReservationMb: environmentMemorySchema,
    memoryLimitMb: environmentMemorySchema,
  })
  .strict()
  .refine(
    (body) =>
      body.memoryLimitMb === null ||
      body.memoryReservationMb === null ||
      body.memoryLimitMb >= body.memoryReservationMb,
    {
      message: "The limit is below the reservation",
      path: ["memoryLimitMb"],
    },
  );
export type PutSiteEnvironmentRequest = z.infer<
  typeof putSiteEnvironmentRequestSchema
>;

export const deploySiteResponseSchema = z.object({
  deploymentId: z.uuid(),
  reused: z.boolean(),
});
export type DeploySiteResponse = z.infer<typeof deploySiteResponseSchema>;

export const putGroupRequestSchema = z.object({
  tags: tagsSchema.optional(),
});
export type PutGroupRequest = z.infer<typeof putGroupRequestSchema>;

/** `?confirm=<resource name>` on a delete or purge that destroys data. */
export const confirmQuerySchema = z.object({
  confirm: z.string().min(1).max(255).optional(),
});
export type ConfirmQuery = z.infer<typeof confirmQuerySchema>;

export const lockLevelParamsSchema = z.object({ level: lockLevelSchema });
export const groupLockParamsSchema = groupParamsSchema.extend(
  lockLevelParamsSchema.shape,
);
export const resourceLockParamsSchema = resourceParamsSchema.extend(
  lockLevelParamsSchema.shape,
);
export const childResourceLockParamsSchema = childResourceParamsSchema.extend(
  lockLevelParamsSchema.shape,
);
export const putLockRequestSchema = z.object({
  notes: z.string().max(1024).nullable().optional(),
});
export type PutLockRequest = z.infer<typeof putLockRequestSchema>;

export const operationParamsSchema = z.object({ operationId: z.uuid() });

export const operationListQuerySchema = listQuerySchema.extend({
  status: operationStatusSchema.optional(),
  group: groupNameSchema.optional(),
  target: z.string().min(1).max(1024).optional(),
});
export type OperationListQuery = z.infer<typeof operationListQuerySchema>;

export const groupActivityQuerySchema = listQuerySchema.extend({
  caller: platformCallerSchema.optional(),
  /** Entries for this resource and everything beneath it. */
  resourceId: resourceIdSchema.optional(),
  since: platformDateTimeSchema.optional(),
});
export type GroupActivityQuery = z.infer<typeof groupActivityQuerySchema>;

export const activityQuerySchema = groupActivityQuerySchema.extend({
  group: groupNameSchema.optional(),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

export const resourceActivityQuerySchema = listQuerySchema.extend({
  caller: platformCallerSchema.optional(),
  since: platformDateTimeSchema.optional(),
});
export type ResourceActivityQuery = z.infer<typeof resourceActivityQuerySchema>;

export const WHAT_IF_OPERATIONS = ["put", "patch", "delete"] as const;
export const whatIfOperationSchema = z.enum(WHAT_IF_OPERATIONS);
export type WhatIfOperation = z.infer<typeof whatIfOperationSchema>;

export const WHAT_IF_MODES = ["incremental", "complete"] as const;
export const whatIfModeSchema = z.enum(WHAT_IF_MODES);

export const whatIfItemSchema = z.object({
  id: resourceIdSchema,
  operation: whatIfOperationSchema.default("put"),
  tags: tagsSchema.optional(),
  properties: propertiesInputSchema.optional(),
});

export const WHAT_IF_MAX_ITEMS = 500;

/**
 * `incremental` plans only what is listed. `complete` also plans a delete for
 * every live resource in the group that is not listed, the shape a Terraform
 * plan or `dz apply` over a whole group needs.
 */
export const whatIfRequestSchema = z.object({
  mode: whatIfModeSchema.default("incremental"),
  resources: z.array(whatIfItemSchema).max(WHAT_IF_MAX_ITEMS),
});
export type WhatIfRequest = z.infer<typeof whatIfRequestSchema>;

export const WHAT_IF_CHANGES = [
  "create",
  "modify",
  "delete",
  "noChange",
] as const;
export const whatIfChangeKindSchema = z.enum(WHAT_IF_CHANGES);
export type WhatIfChangeKind = z.infer<typeof whatIfChangeKindSchema>;

export const propertyDiffSchema = z.object({
  /** `properties.a.b` or `tags.key`; arrays are compared whole. */
  path: z.string(),
  kind: z.enum(["add", "remove", "change"]),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
});
export type PropertyDiff = z.infer<typeof propertyDiffSchema>;

const whatIfStateSchema = z.object({
  properties: z.record(z.string(), z.unknown()),
  tags: tagsSchema,
});

export const whatIfChangeSchema = z.object({
  resourceId: resourceIdSchema,
  type: resourceTypeSchema,
  change: whatIfChangeKindSchema,
  operation: whatIfOperationSchema,
  before: whatIfStateSchema.nullable(),
  after: whatIfStateSchema.nullable(),
  diffs: z.array(propertyDiffSchema),
  /** The etag the plan was computed against; null when nothing exists yet. */
  etag: z.string().nullable(),
  /** Whether applying would be a 202 with an operation, or finish inline. */
  execution: z.enum(["sync", "async"]),
  /** True when applying needs `?confirm=<name>`. */
  confirmationRequired: z.boolean(),
  /** Why applying would be refused right now; null when nothing blocks it. */
  blockedBy: platformErrorDetailSchema.nullable(),
  /** Things that are valid but probably not intended; absent when there are none. */
  warnings: z.array(z.string()).optional(),
});
export type WhatIfChange = z.infer<typeof whatIfChangeSchema>;

export const whatIfResultSchema = z.object({
  changes: z.array(whatIfChangeSchema),
  summary: z.object({
    create: z.number().int(),
    modify: z.number().int(),
    delete: z.number().int(),
    noChange: z.number().int(),
    blocked: z.number().int(),
  }),
});
export type WhatIfResult = z.infer<typeof whatIfResultSchema>;

/** The 202 body: poll the operation, then read the resource. */
export const acceptedWriteSchema = z.object({
  operation: operationSchema,
  /** Null when the write removes the resource. */
  resource: resourceSchema.nullable(),
});
export type AcceptedWrite = z.infer<typeof acceptedWriteSchema>;
