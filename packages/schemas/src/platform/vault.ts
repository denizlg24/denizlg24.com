import { z } from "zod";

import {
  etagSchema,
  platformCallerSchema,
  platformDateTimeSchema,
  resourceNameSchema,
  tagsSchema,
} from "./common";
import { secretNameSchema } from "./references";
import { groupParamsSchema } from "./requests";
import { resourceIdSchema } from "./resource-id";

/** Which resolver a site's deploy environment comes from. */
export const SETTINGS_SOURCES = ["legacy", "platform"] as const;
export const settingsSourceSchema = z.enum(SETTINGS_SOURCES);
export type SettingsSource = (typeof SETTINGS_SOURCES)[number];
export const DEFAULT_SETTINGS_SOURCE: SettingsSource = "legacy";

export const KEY_ALGORITHMS = ["Ed25519", "ES256", "AES-256"] as const;

/** Optional header naming the client surface behind a write or reveal. */
export const PLATFORM_CALLER_HEADER = "x-platform-caller";
export const DEFAULT_PLATFORM_CALLER = "portal";

export const SECRET_VALUE_MAX_BYTES = 64 * 1024;
const SECRET_VALUE_MESSAGE = `A secret value is 1 to ${SECRET_VALUE_MAX_BYTES} bytes`;

export const secretValueSchema = z
  .string()
  .min(1, SECRET_VALUE_MESSAGE)
  .refine(
    (value) => new TextEncoder().encode(value).length <= SECRET_VALUE_MAX_BYTES,
    { message: SECRET_VALUE_MESSAGE },
  );

export const vaultParamsSchema = groupParamsSchema.extend({
  vault: resourceNameSchema,
});
export const secretParamsSchema = vaultParamsSchema.extend({
  secret: secretNameSchema,
});
export const secretVersionParamsSchema = secretParamsSchema.extend({
  version: z.coerce.number().int().min(1),
});

/** No `.partial()`: zod 4 would apply the property defaults to omitted fields. */
export const putVaultRequestSchema = z.object({
  tags: tagsSchema.optional(),
  properties: z
    .object({
      softDeleteRetentionDays: z.number().int().min(1).max(90).optional(),
      purgeProtection: z.boolean().optional(),
    })
    .optional(),
});
export type PutVaultRequest = z.infer<typeof putVaultRequestSchema>;

const contentTypeSchema = z.string().min(1).max(255);

export const setSecretRequestSchema = z.object({
  value: secretValueSchema,
  contentType: contentTypeSchema.nullable().optional(),
  notBefore: platformDateTimeSchema.nullable().optional(),
  expiresAt: platformDateTimeSchema.nullable().optional(),
  tags: tagsSchema.optional(),
  /** State of the new version; a version can start disabled and be enabled later. */
  enabled: z.boolean().optional(),
  managedBy: resourceIdSchema.nullable().optional(),
});
export type SetSecretRequest = z.infer<typeof setSecretRequestSchema>;

export const updateSecretRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    contentType: contentTypeSchema.nullable().optional(),
    notBefore: platformDateTimeSchema.nullable().optional(),
    expiresAt: platformDateTimeSchema.nullable().optional(),
    tags: tagsSchema.optional(),
    managedBy: resourceIdSchema.nullable().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: "Nothing to update",
  });
export type UpdateSecretRequest = z.infer<typeof updateSecretRequestSchema>;

export const updateSecretVersionRequestSchema = z.object({
  enabled: z.boolean(),
});

export const revealSecretRequestSchema = z.object({
  version: z.number().int().min(1).optional(),
});
export type RevealSecretRequest = z.infer<typeof revealSecretRequestSchema>;

export const revealedSecretSchema = z.object({
  id: resourceIdSchema,
  version: z.number().int(),
  value: z.string(),
  contentType: z.string().nullable(),
  revealedAt: platformDateTimeSchema,
});
export type RevealedSecret = z.infer<typeof revealedSecretSchema>;

export const secretVersionSchema = z.object({
  version: z.number().int(),
  enabled: z.boolean(),
  current: z.boolean(),
  createdAt: platformDateTimeSchema,
  createdBy: platformCallerSchema,
});
export type SecretVersion = z.infer<typeof secretVersionSchema>;

export const rewrapResultSchema = z.object({
  id: resourceIdSchema,
  wrappingKeyId: z.string(),
  rewrapped: z.boolean(),
  etag: etagSchema,
});
export type RewrapResult = z.infer<typeof rewrapResultSchema>;
