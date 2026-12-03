import { z } from "zod";

export const PLATFORM_API_PREFIX = "/platform/v1";
export const PLATFORM_LOCATION = "forge";
export const PLATFORM_GROUP = "platform";

const RESOURCE_NAME_PATTERN = /^[a-z][a-z0-9-]{1,62}$/;
const CHILD_NAME_PATTERN = /^[a-z0-9][a-z0-9.-]{0,252}$/;

/** Names are unique per (group, type); the physical name is a separate property. */
export const resourceNameSchema = z
  .string()
  .regex(RESOURCE_NAME_PATTERN, "Expected ^[a-z][a-z0-9-]{1,62}$");
export const groupNameSchema = resourceNameSchema;

/** Child resources such as domains are named by what they are, a hostname. */
export const childResourceNameSchema = z
  .string()
  .regex(CHILD_NAME_PATTERN, "Expected ^[a-z0-9][a-z0-9.-]{0,252}$");

export const TAG_LIMIT = 50;
export const tagsSchema = z
  .record(z.string().min(1).max(64), z.string().max(256))
  .refine((tags) => Object.keys(tags).length <= TAG_LIMIT, {
    message: `At most ${TAG_LIMIT} tags`,
  });
export type Tags = z.infer<typeof tagsSchema>;

export const platformDateTimeSchema = z.iso.datetime({ offset: true });

export const PROVISIONING_STATES = [
  "Creating",
  "Updating",
  "Deleting",
  "Succeeded",
  "Failed",
] as const;
export const provisioningStateSchema = z.enum(PROVISIONING_STATES);
export type ProvisioningState = z.infer<typeof provisioningStateSchema>;

/** Who made a write: the client surface, or the platform itself. */
export const PLATFORM_CALLERS = [
  "portal",
  "cli",
  "terraform",
  "mcp",
  "agent",
  "system",
  "backfill",
] as const;
export const platformCallerSchema = z.enum(PLATFORM_CALLERS);
export type PlatformCaller = z.infer<typeof platformCallerSchema>;

export const systemDataSchema = z.object({
  createdAt: platformDateTimeSchema,
  createdBy: platformCallerSchema,
  lastModifiedAt: platformDateTimeSchema,
  lastModifiedBy: platformCallerSchema,
});
export type SystemData = z.infer<typeof systemDataSchema>;

const ETAG_PATTERN = /^W\/"(\d+)"$/;
export const etagSchema = z.string().regex(ETAG_PATTERN);

export function formatEtag(revision: number): string {
  return `W/"${revision}"`;
}

export function parseEtag(etag: string): number | null {
  const match = ETAG_PATTERN.exec(etag);
  return match?.[1] === undefined ? null : Number(match[1]);
}

export const platformErrorDetailSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z
    .array(z.object({ code: z.string(), message: z.string() }))
    .optional(),
});
export type PlatformErrorDetail = z.infer<typeof platformErrorDetailSchema>;

export const platformErrorResponseSchema = z.object({
  error: platformErrorDetailSchema,
});
export type PlatformErrorResponse = z.infer<typeof platformErrorResponseSchema>;

export const LIST_LIMIT_DEFAULT = 100;
export const LIST_LIMIT_MAX = 500;

export const listQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(LIST_LIMIT_MAX)
    .default(LIST_LIMIT_DEFAULT),
  cursor: z.string().min(1).max(512).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export function listResponseSchema<T extends z.ZodType>(item: T) {
  return z.object({
    value: z.array(item),
    nextCursor: z.string().nullable(),
  });
}
