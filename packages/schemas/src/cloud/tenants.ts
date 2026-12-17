import { z } from "zod";

import { MIN_PASSWORD_LENGTH } from "./auth";
import { cloudDateTimeSchema } from "./common";
import { oauthClientSummarySchema, oauthResourceSummarySchema } from "./oauth";

/**
 * Claim stamped on every token issued to a tenant's client. First-party
 * tokens never carry it, and tenant tokens never carry `superuser` — even
 * when the person signing in is the owner.
 */
export const OAUTH_TENANT_CLAIM = "tenant";

/**
 * The client_credentials scope a tenant's service client holds. The plugin
 * requires one; it grants nothing beyond being a machine of that tenant.
 */
export const OAUTH_SERVICE_SCOPE = "service";

export const authRealmSchema = z.enum(["cloud", "public"]);
export type AuthRealm = z.infer<typeof authRealmSchema>;

export const tenantSignupPolicySchema = z.enum(["open", "invite", "closed"]);
export type TenantSignupPolicy = z.infer<typeof tenantSignupPolicySchema>;

export const tenantMfaPolicySchema = z.enum(["required", "optional"]);
export type TenantMfaPolicy = z.infer<typeof tenantMfaPolicySchema>;

export const tenantMemberRoleSchema = z.enum(["owner", "admin"]);
export type TenantMemberRole = z.infer<typeof tenantMemberRoleSchema>;

/** Route segments in the auth app that sit beside `/apps/[slug]`. */
const RESERVED_TENANT_SLUGS = new Set(["new"]);

export const tenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, {
    message: "Lowercase letters, digits and dashes; 1–40 characters",
  })
  .refine((slug) => !RESERVED_TENANT_SLUGS.has(slug), {
    message: "Reserved",
  });

const httpsUrlSchema = z
  .url({ abort: true })
  .refine((value) => new URL(value).protocol === "https:", {
    message: "Must be an https URL",
  });

// Uploaded logos are rasterized and bounded before being stored with the profile.
// Existing apps can keep their HTTPS branding URL.
export const uploadedLogoSchema = z
  .string()
  .max(180_000)
  .regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/);

const tenantProfileShape = {
  name: z.string().trim().min(1).max(80),
  logoUrl: z.union([uploadedLogoSchema, httpsUrlSchema]).nullable().optional(),
  homepageUrl: httpsUrlSchema.nullable().optional(),
  privacyUrl: httpsUrlSchema.nullable().optional(),
  termsUrl: httpsUrlSchema.nullable().optional(),
  signup: tenantSignupPolicySchema.optional(),
  mfa: tenantMfaPolicySchema.optional(),
  requireVerifiedEmail: z.boolean().optional(),
};

export const createTenantInputSchema = z.object({
  slug: tenantSlugSchema,
  ...tenantProfileShape,
  audienceId: z.string().min(1).nullable().optional(),
});
export type CreateTenantInput = z.infer<typeof createTenantInputSchema>;

export const updateTenantInputSchema = z
  .object({
    ...tenantProfileShape,
    name: tenantProfileShape.name.optional(),
    disabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });
export type UpdateTenantInput = z.infer<typeof updateTenantInputSchema>;

export const tenantSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  homepageUrl: z.string().nullable(),
  privacyUrl: z.string().nullable(),
  termsUrl: z.string().nullable(),
  signup: tenantSignupPolicySchema,
  mfa: tenantMfaPolicySchema,
  requireVerifiedEmail: z.boolean(),
  disabled: z.boolean(),
  /** How the caller relates to it; the owner of the whole service sees every tenant. */
  access: z.enum(["owner", "admin", "superuser"]),
  audienceId: z.string().nullable().default(null),
  clientCount: z.number().int().nonnegative(),
  userCount: z.number().int().nonnegative(),
  createdAt: cloudDateTimeSchema,
});
export type TenantSummary = z.infer<typeof tenantSummarySchema>;

export const tenantMemberSchema = z.object({
  userId: z.string(),
  username: z.string().nullable(),
  email: z.string(),
  name: z.string(),
  role: tenantMemberRoleSchema,
  createdAt: cloudDateTimeSchema,
});
export type TenantMember = z.infer<typeof tenantMemberSchema>;

export const OAUTH_AUDIENCE_MEMBERSHIP_CLAIM = "app_audience";

export const audienceEmail = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(255));
export const audiencePolicySchema = z.object({
  name: z.string().trim().min(1).max(80),
  access: z.enum(["open", "emails"]),
  emails: z
    .array(audienceEmail)
    .max(2000)
    .transform((emails) => [...new Set(emails)].sort()),
  mfa: z.enum(["optional", "required", "unenrolled"]),
});
export type AudiencePolicy = z.infer<typeof audiencePolicySchema>;
export const audienceSchema = audiencePolicySchema.extend({
  id: z.string(),
  version: z.number().int(),
  apps: z.array(z.object({ slug: z.string(), name: z.string() })),
});
export type Audience = z.infer<typeof audienceSchema>;
export const audienceEmailSchema = z.object({ email: audienceEmail });
export const inviteAudienceInputSchema = audienceEmailSchema.extend({
  clientId: z.string().min(1),
  destination: z.url().max(2048),
});
export const inviteAudienceResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("invited"),
    token: z.string(),
    expiresAt: cloudDateTimeSchema,
    /** The audience the address was added to, when it was not listed yet. */
    addedTo: z.string().nullable(),
  }),
  /** The address already has an account: listing it was all it needed. */
  z.object({ status: z.literal("account"), addedTo: z.string().nullable() }),
]);
export type InviteAudienceResult = z.infer<typeof inviteAudienceResultSchema>;
export const audiencePersonSchema = z.object({
  email: z.string(),
  name: z.string().nullable(),
  account: z.boolean(),
  audiences: z.array(z.string()),
});
export type AudiencePerson = z.infer<typeof audiencePersonSchema>;
export const invitationInfoSchema = z.object({
  email: z.string(),
  appName: z.string(),
  logoUrl: z.string().nullable(),
  destination: z.url(),
  mfa: z.enum(["optional", "required", "unenrolled"]),
});
export type InvitationInfo = z.infer<typeof invitationInfoSchema>;

export const tenantDetailSchema = z.object({
  tenant: tenantSummarySchema,
  clients: z.array(oauthClientSummarySchema),
  resources: z.array(oauthResourceSummarySchema),
  members: z.array(tenantMemberSchema),
  invitations: z
    .array(
      z.object({
        id: z.string(),
        email: z.string(),
        clientId: z.string().default(""),
        destination: z.string().default(""),
        expiresAt: cloudDateTimeSchema,
      }),
    )
    .default([]),
});
export type TenantDetail = z.infer<typeof tenantDetailSchema>;

export const createTenantResourceInputSchema = z.object({
  identifier: httpsUrlSchema,
  name: z.string().trim().min(1).max(80),
});
export type CreateTenantResourceInput = z.infer<
  typeof createTenantResourceInputSchema
>;

export const addTenantMemberInputSchema = z.object({
  /** Username or email of an existing deniz account. */
  account: z.string().trim().min(1).max(255),
  role: tenantMemberRoleSchema.default("admin"),
});
export type AddTenantMemberInput = z.infer<typeof addTenantMemberInputSchema>;

export const tenantUserSchema = z.object({
  id: z.string(),
  username: z.string().nullable(),
  email: z.string(),
  name: z.string(),
  emailVerified: z.boolean(),
  twoFactorEnabled: z.boolean(),
  /** Client ids this person has granted access to. */
  clients: z.array(z.string()),
  firstGrantedAt: cloudDateTimeSchema.nullable(),
  lastIssuedAt: cloudDateTimeSchema.nullable(),
  blocked: z.boolean(),
});
export type TenantUser = z.infer<typeof tenantUserSchema>;

export const tenantUserListSchema = z.object({
  users: z.array(tenantUserSchema),
  total: z.number().int().nonnegative(),
});
export type TenantUserList = z.infer<typeof tenantUserListSchema>;

export const blockTenantUserInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});
export type BlockTenantUserInput = z.infer<typeof blockTenantUserInputSchema>;

/** What the sign-in screens may show about the app someone is signing in to. Public. */
export const publicTenantSchema = z.object({
  slug: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  homepageUrl: z.string().nullable(),
  privacyUrl: z.string().nullable(),
  termsUrl: z.string().nullable(),
  signup: tenantSignupPolicySchema,
  mfa: audiencePolicySchema.shape.mfa,
});
export type PublicTenant = z.infer<typeof publicTenantSchema>;

/**
 * A "Back to {app}" link the account pages may show: `url` is the requested
 * page, confirmed to sit on an origin the client registered a redirect on.
 * Public.
 */
export const tenantReturnLinkSchema = z.object({
  url: z.url(),
  tenant: publicTenantSchema,
});
export type TenantReturnLink = z.infer<typeof tenantReturnLinkSchema>;

export const connectedAppSchema = z.object({
  clientId: z.string(),
  name: z.string().nullable(),
  uri: z.string().nullable(),
  tenant: z
    .object({
      slug: z.string(),
      name: z.string(),
      logoUrl: z.string().nullable(),
    })
    .nullable(),
  scopes: z.array(z.string()),
  grantedAt: cloudDateTimeSchema.nullable(),
  lastIssuedAt: cloudDateTimeSchema.nullable(),
});
export type ConnectedApp = z.infer<typeof connectedAppSchema>;

export const accountSummarySchema = z.object({
  id: z.string(),
  realm: authRealmSchema,
  username: z.string().nullable(),
  email: z.string(),
  emailVerified: z.boolean(),
  name: z.string(),
  twoFactorEnabled: z.boolean(),
  /** Tenants this account manages, for the auth app's navigation. */
  tenants: z.array(z.object({ slug: z.string(), name: z.string() })),
  superuser: z.boolean(),
});
export type AccountSummary = z.infer<typeof accountSummarySchema>;

/**
 * Self-service sign-up happens inside an authorization: `clientId` names the
 * app the person is signing up for, and that app's tenant must allow it.
 */
export const publicSignUpInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email().trim().toLowerCase().max(255),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(128),
  clientId: z.string().min(1).max(255),
  /**
   * Where the verification link lands, signed in: usually the authorization
   * URL the person started from, so verifying resumes it. Must be on the
   * API or the auth app.
   */
  callbackURL: z.url().optional(),
});
export type PublicSignUpInput = z.infer<typeof publicSignUpInputSchema>;

/**
 * Identical whether or not the address already had an account, so the
 * endpoint cannot be used to test which addresses are registered. The
 * verification link is what signs a new account in.
 */
export const publicSignUpResultSchema = z.object({
  verificationSent: z.literal(true),
});
export type PublicSignUpResult = z.infer<typeof publicSignUpResultSchema>;

/** One row of the owner's view of every deniz account, cloud and public. */
export const directoryUserSchema = z.object({
  id: z.string(),
  username: z.string().nullable(),
  email: z.string(),
  name: z.string(),
  realm: authRealmSchema,
  role: z.string().nullable(),
  status: z.string().nullable(),
  banned: z.boolean(),
  emailVerified: z.boolean(),
  twoFactorEnabled: z.boolean(),
  passkeys: z.number().int().nonnegative(),
  createdAt: cloudDateTimeSchema,
  lastSeenAt: cloudDateTimeSchema.nullable(),
  /** Apps (tenant names, or first-party client names) it holds a grant on. */
  apps: z.array(z.string()),
  audiences: z.array(z.string()),
});
export type DirectoryUser = z.infer<typeof directoryUserSchema>;

export const directorySessionSchema = z.object({
  id: z.string(),
  createdAt: cloudDateTimeSchema,
  updatedAt: cloudDateTimeSchema,
  expiresAt: cloudDateTimeSchema,
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  /** The caller's own session. */
  current: z.boolean(),
});
export type DirectorySession = z.infer<typeof directorySessionSchema>;

export const directoryPasskeySchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  deviceType: z.string().nullable(),
  backedUp: z.boolean(),
  createdAt: cloudDateTimeSchema.nullable(),
});
export type DirectoryPasskey = z.infer<typeof directoryPasskeySchema>;

export const directoryGrantSchema = z.object({
  clientId: z.string(),
  clientName: z.string().nullable(),
  /** The tenant's name when the client belongs to an app. */
  app: z.string().nullable(),
  activeTokens: z.number().int().nonnegative(),
  lastIssuedAt: cloudDateTimeSchema.nullable(),
  consented: z.boolean(),
});
export type DirectoryGrant = z.infer<typeof directoryGrantSchema>;

export const directoryMembershipSchema = z.object({
  slug: z.string(),
  name: z.string(),
  role: z.string(),
});
export type DirectoryMembership = z.infer<typeof directoryMembershipSchema>;

export const directoryUserDetailSchema = z.object({
  user: directoryUserSchema,
  sessions: z.array(directorySessionSchema),
  passkeys: z.array(directoryPasskeySchema),
  grants: z.array(directoryGrantSchema),
  memberships: z.array(directoryMembershipSchema),
});
export type DirectoryUserDetail = z.infer<typeof directoryUserDetailSchema>;

/** A session started: the sign-in log, newest first. */
export const directoryActivitySchema = z.object({
  sessionId: z.string(),
  userId: z.string(),
  username: z.string().nullable(),
  email: z.string(),
  realm: authRealmSchema,
  createdAt: cloudDateTimeSchema,
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  active: z.boolean(),
});
export type DirectoryActivity = z.infer<typeof directoryActivitySchema>;

export const directoryRevokedSchema = z.object({
  revoked: z.number().int().nonnegative(),
  /** Only "sign out everywhere": refresh tokens revoked. */
  grantsRevoked: z.number().int().nonnegative().optional(),
  /** Only "sign out everywhere": trusted-device rows deleted. */
  trustedDevicesForgotten: z.number().int().nonnegative().optional(),
});
export type DirectoryRevoked = z.infer<typeof directoryRevokedSchema>;
