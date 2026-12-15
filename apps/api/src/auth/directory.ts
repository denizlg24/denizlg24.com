import {
  authAudience,
  authOauthClient,
  authOauthConsent,
  authOauthRefreshToken,
  authPasskey,
  authSession,
  authTenant,
  authUser,
  users as cloudUsers,
} from "@repo/cloud-core/db/schema";
import type { DirectoryUser } from "@repo/schemas/cloud";
import { count, desc, isNull, max } from "drizzle-orm";
import { Hono } from "hono";
import { type IdentityVariables, requireIdentity } from "./identity";
import { parseClientMetadata, tenantOfClientMetadata } from "./tenancy";
import type { TenantRouteOptions } from "./tenants";

/** Every account across the cloud, for the service owner only. */
export function directoryRoutes(options: TenantRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: IdentityVariables }>();
  app.use("*", requireIdentity(options, { twoFactor: true }));
  app.use("*", async (c, next) => {
    if (!c.get("identity").superuser)
      return c.json(
        {
          error: {
            code: "FORBIDDEN",
            message: "Only the service owner sees every account.",
          },
        },
        403,
      );
    c.header("Cache-Control", "no-store");
    return next();
  });

  app.get("/", async (c) => {
    const [
      users,
      sessions,
      passkeys,
      grants,
      consents,
      clients,
      tenants,
      audiences,
      legacy,
    ] = await Promise.all([
      db.select().from(authUser).orderBy(desc(authUser.createdAt)),
      db
        .select({
          userId: authSession.userId,
          last: max(authSession.updatedAt),
        })
        .from(authSession)
        .groupBy(authSession.userId),
      db
        .select({ userId: authPasskey.userId, value: count() })
        .from(authPasskey)
        .groupBy(authPasskey.userId),
      db
        .selectDistinct({
          userId: authOauthRefreshToken.userId,
          clientId: authOauthRefreshToken.clientId,
        })
        .from(authOauthRefreshToken)
        .where(isNull(authOauthRefreshToken.revoked)),
      db
        .selectDistinct({
          userId: authOauthConsent.userId,
          clientId: authOauthConsent.clientId,
        })
        .from(authOauthConsent),
      db
        .select({
          clientId: authOauthClient.clientId,
          name: authOauthClient.name,
          metadata: authOauthClient.metadata,
        })
        .from(authOauthClient),
      db.select({ id: authTenant.id, name: authTenant.name }).from(authTenant),
      db
        .select({ name: authAudience.name, emails: authAudience.emails })
        .from(authAudience),
      db.select({ id: cloudUsers.id, role: cloudUsers.role }).from(cloudUsers),
    ]);
    const tenantNames = new Map(tenants.map((t) => [t.id, t.name]));
    const appOf = new Map(
      clients.map((client) => {
        const tenant = tenantOfClientMetadata(
          parseClientMetadata(client.metadata),
        );
        return [
          client.clientId,
          (tenant && tenantNames.get(tenant)) ?? client.name ?? client.clientId,
        ];
      }),
    );
    // A cloud account's role lives on its `users` row; `auth_user.role` holds
    // Better Auth's admin/user mapping of it.
    const cloudRole = new Map(legacy.map((row) => [row.id, row.role]));
    const lastSeen = new Map(sessions.map((s) => [s.userId, s.last]));
    const passkeyCount = new Map(passkeys.map((p) => [p.userId, p.value]));
    const appsOf = new Map<string, Set<string>>();
    for (const row of [...grants, ...consents]) {
      if (!row.userId) continue;
      const name = appOf.get(row.clientId);
      if (!name) continue;
      const set = appsOf.get(row.userId) ?? new Set<string>();
      set.add(name);
      appsOf.set(row.userId, set);
    }
    const data: DirectoryUser[] = users.map((user) => ({
      id: user.id,
      username: user.username,
      email: user.email,
      name: user.name,
      realm: user.realm,
      role: cloudRole.get(user.id) ?? user.role,
      status: user.status,
      banned: user.banned === true,
      emailVerified: user.emailVerified,
      twoFactorEnabled: user.twoFactorEnabled === true,
      passkeys: passkeyCount.get(user.id) ?? 0,
      createdAt: user.createdAt.toISOString(),
      lastSeenAt: lastSeen.get(user.id)?.toISOString() ?? null,
      apps: [...(appsOf.get(user.id) ?? [])].sort(),
      audiences: audiences
        .filter((a) => a.emails.includes(user.email))
        .map((a) => a.name),
    }));
    return c.json({ data });
  });
  return app;
}
