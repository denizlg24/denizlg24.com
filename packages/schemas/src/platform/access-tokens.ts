import { z } from "zod";

import { platformDateTimeSchema } from "./common";

export const ACCESS_TOKEN_SCOPES = ["read", "write"] as const;
export const accessTokenScopeSchema = z.enum(ACCESS_TOKEN_SCOPES);
export type AccessTokenScope = z.infer<typeof accessTokenScopeSchema>;

export const ACCESS_TOKEN_PREFIX = "dzp_";
export const ACCESS_TOKEN_RANDOM_LENGTH = 40;
/** Characters of the secret kept in clear for lists: `dzp_` plus four. */
export const ACCESS_TOKEN_LISTED_PREFIX_LENGTH = 8;
export const ACCESS_TOKEN_MAX_EXPIRY_DAYS = 3650;

export const accessTokenSecretSchema = z
  .string()
  .regex(
    new RegExp(
      `^${ACCESS_TOKEN_PREFIX}[0-9A-Za-z]{${ACCESS_TOKEN_RANDOM_LENGTH}}$`,
    ),
  );

export const accessTokenSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  prefix: z.string(),
  scope: accessTokenScopeSchema,
  createdAt: platformDateTimeSchema,
  expiresAt: platformDateTimeSchema.nullable(),
  lastUsedAt: platformDateTimeSchema.nullable(),
});
export type AccessToken = z.infer<typeof accessTokenSchema>;

export const accessTokenListSchema = z.object({
  value: z.array(accessTokenSchema),
});

export const createAccessTokenRequestSchema = z.object({
  name: z.string().trim().min(1).max(64),
  scope: accessTokenScopeSchema,
  expiresInDays: z
    .number()
    .int()
    .min(1)
    .max(ACCESS_TOKEN_MAX_EXPIRY_DAYS)
    .nullable()
    .default(null),
});
export type CreateAccessTokenRequest = z.infer<
  typeof createAccessTokenRequestSchema
>;

/** `token` is the only time the secret is ever returned. */
export const createdAccessTokenSchema = z.object({
  token: accessTokenSecretSchema,
  accessToken: accessTokenSchema,
});
export type CreatedAccessToken = z.infer<typeof createdAccessTokenSchema>;

export const accessTokenParamsSchema = z.object({ id: z.uuid() });
