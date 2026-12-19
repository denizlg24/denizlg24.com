import { type InferSelectModel, relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { authOauthClient, authUser } from "./auth-schema";

/** A sign-in policy shared by all apps that select it. */
export const authAudience = pgTable("auth_audience", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  access: text("access", { enum: ["open", "emails"] }).notNull(),
  emails: text("emails").array().notNull(),
  mfa: text("mfa", { enum: ["optional", "required", "unenrolled"] }).notNull(),
  version: integer("version").default(1).notNull(),
});

/**
 * Someone else's app that signs people in with deniz auth. Its clients carry
 * the tenant id in `auth_oauth_client.metadata.tenant`; its resources in
 * `auth_oauth_resource.tenant_id`.
 */
export const authTenant = pgTable("auth_tenant", {
  id: text("id").primaryKey(),
  audienceId: text("audience_id").references(() => authAudience.id, {
    onDelete: "restrict",
  }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  logoUrl: text("logo_url"),
  homepageUrl: text("homepage_url"),
  privacyUrl: text("privacy_url"),
  termsUrl: text("terms_url"),
  signup: text("signup", { enum: ["open", "invite", "closed"] })
    .default("closed")
    .notNull(),
  mfa: text("mfa", { enum: ["required", "optional"] })
    .default("optional")
    .notNull(),
  requireVerifiedEmail: boolean("require_verified_email")
    .default(true)
    .notNull(),
  disabled: boolean("disabled").default(false).notNull(),
  createdBy: text("created_by").references(() => authUser.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/** The developers who manage a tenant. The owner adds them; there is no self-service. */
export const authTenantMember = pgTable(
  "auth_tenant_member",
  {
    tenantId: text("tenant_id")
      .notNull()
      .references(() => authTenant.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "admin"] })
      .default("admin")
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.userId] }),
    index("auth_tenant_member_user_idx").on(table.userId),
  ],
);

/** An account barred from one tenant's apps; every other app is unaffected. */
export const authTenantBlock = pgTable(
  "auth_tenant_block",
  {
    tenantId: text("tenant_id")
      .notNull()
      .references(() => authTenant.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    reason: text("reason"),
    createdBy: text("created_by").references(() => authUser.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.userId] })],
);

export const authAudienceInvite = pgTable(
  "auth_audience_invite",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => authTenant.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    audienceId: text("audience_id")
      .notNull()
      .references(() => authAudience.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    clientId: text("client_id")
      .notNull()
      .references(() => authOauthClient.clientId, { onDelete: "cascade" }),
    destination: text("destination").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [unique().on(table.clientId, table.email)],
);

export const authTenantRelations = relations(authTenant, ({ one, many }) => ({
  audience: one(authAudience, {
    fields: [authTenant.audienceId],
    references: [authAudience.id],
  }),
  members: many(authTenantMember),
  blocks: many(authTenantBlock),
}));

export const authTenantMemberRelations = relations(
  authTenantMember,
  ({ one }) => ({
    tenant: one(authTenant, {
      fields: [authTenantMember.tenantId],
      references: [authTenant.id],
    }),
    user: one(authUser, {
      fields: [authTenantMember.userId],
      references: [authUser.id],
    }),
  }),
);

export const authTenantBlockRelations = relations(
  authTenantBlock,
  ({ one }) => ({
    tenant: one(authTenant, {
      fields: [authTenantBlock.tenantId],
      references: [authTenant.id],
    }),
  }),
);

export type AuthTenant = InferSelectModel<typeof authTenant>;
export type AuthTenantMember = InferSelectModel<typeof authTenantMember>;
