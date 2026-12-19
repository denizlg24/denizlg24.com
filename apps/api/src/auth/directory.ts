import type { Database } from "@repo/cloud-core";
import {
  authAudience,
  authOauthAccessToken,
  authOauthClient,
  authOauthConsent,
  authOauthRefreshToken,
  authPasskey,
  authSession,
  authTenant,
  authTenantMember,
  authUser,
  authVerification,
  users as cloudUsers,
} from "@repo/cloud-core/db/schema";
import type {
  DirectoryActivity,
  DirectoryGrant,
  DirectoryUser,
  DirectoryUserDetail,
} from "@repo/schemas/cloud";
import {
  and,
  count,
  desc,
  eq,
  isNull,
  like,
  lt,
  max,
  ne,
  sql,
} from "drizzle-orm";
import { Hono } from "hono";
import { type IdentityVariables, requireIdentity } from "./identity";
import { parseClientMetadata, tenantOfClientMetadata } from "./tenancy";
import type { TenantRouteOptions } from "./tenants";

function fail(code: string, message: string) {
  return { error: { code, message } } as const;
}

/** Every account, or the one named, in the list's shape. */
async function loadDirectoryUsers(
  db: Database,
  userId?: string,
): Promise<DirectoryUser[]> {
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
    db
      .select()
      .from(authUser)
      .where(userId ? eq(authUser.id, userId) : undefined)
      .orderBy(desc(authUser.createdAt)),
    db
      .select({
        userId: authSession.userId,
        last: max(authSession.updatedAt),
      })
      .from(authSession)
      .where(userId ? eq(authSession.userId, userId) : undefined)
      .groupBy(authSession.userId),
    db
      .select({ userId: authPasskey.userId, value: count() })
      .from(authPasskey)
      .where(userId ? eq(authPasskey.userId, userId) : undefined)
      .groupBy(authPasskey.userId),
    db
      .selectDistinct({
        userId: authOauthRefreshToken.userId,
        clientId: authOauthRefreshToken.clientId,
      })
      .from(authOauthRefreshToken)
      .where(
        and(
          isNull(authOauthRefreshToken.revoked),
          userId ? eq(authOauthRefreshToken.userId, userId) : undefined,
        ),
      ),
    db
      .selectDistinct({
        userId: authOauthConsent.userId,
        clientId: authOauthConsent.clientId,
      })
      .from(authOauthConsent)
      .where(userId ? eq(authOauthConsent.userId, userId) : undefined),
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
  return users.map((user) => ({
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
}

async function loadGrants(db: Database, userId: string) {
  const [tokens, consents, clients, tenants] = await Promise.all([
    db
      .select({
        clientId: authOauthRefreshToken.clientId,
        active:
          sql<number>`count(*) filter (where ${authOauthRefreshToken.revoked} is null and ${authOauthRefreshToken.expiresAt} > now())`.mapWith(
            Number,
          ),
        lastIssuedAt: max(authOauthRefreshToken.createdAt),
      })
      .from(authOauthRefreshToken)
      .where(eq(authOauthRefreshToken.userId, userId))
      .groupBy(authOauthRefreshToken.clientId),
    db
      .selectDistinct({ clientId: authOauthConsent.clientId })
      .from(authOauthConsent)
      .where(eq(authOauthConsent.userId, userId)),
    db
      .select({
        clientId: authOauthClient.clientId,
        name: authOauthClient.name,
        metadata: authOauthClient.metadata,
      })
      .from(authOauthClient),
    db.select({ id: authTenant.id, name: authTenant.name }).from(authTenant),
  ]);
  const tenantNames = new Map(tenants.map((t) => [t.id, t.name]));
  const clientById = new Map(clients.map((c) => [c.clientId, c]));
  const tokenByClient = new Map(tokens.map((t) => [t.clientId, t]));
  const consented = new Set(consents.map((c) => c.clientId));
  const clientIds = new Set([...tokenByClient.keys(), ...consented]);
  const grants: DirectoryGrant[] = [...clientIds].map((clientId) => {
    const client = clientById.get(clientId);
    const tenant = client
      ? tenantOfClientMetadata(parseClientMetadata(client.metadata))
      : null;
    const token = tokenByClient.get(clientId);
    return {
      clientId,
      clientName: client?.name ?? null,
      app: (tenant && tenantNames.get(tenant)) ?? null,
      activeTokens: token?.active ?? 0,
      lastIssuedAt: token?.lastIssuedAt?.toISOString() ?? null,
      consented: consented.has(clientId),
    };
  });
  return grants.sort((a, b) =>
    (b.lastIssuedAt ?? "").localeCompare(a.lastIssuedAt ?? ""),
  );
}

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

  app.get("/", async (c) => c.json({ data: await loadDirectoryUsers(db) }));

  app.get("/activity", async (c) => {
    const limitParam = c.req.query("limit");
    const limit = limitParam === undefined ? 100 : Number(limitParam);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return c.json(fail("INVALID_INPUT", "limit must be 1 to 500"), 400);
    }
    const beforeParam = c.req.query("before");
    const before = beforeParam === undefined ? null : new Date(beforeParam);
    if (before && Number.isNaN(before.getTime())) {
      return c.json(fail("INVALID_INPUT", "before must be an ISO date"), 400);
    }
    const rows = await db
      .select({
        sessionId: authSession.id,
        userId: authSession.userId,
        username: authUser.username,
        email: authUser.email,
        realm: authUser.realm,
        createdAt: authSession.createdAt,
        expiresAt: authSession.expiresAt,
        ipAddress: authSession.ipAddress,
        userAgent: authSession.userAgent,
      })
      .from(authSession)
      .innerJoin(authUser, eq(authUser.id, authSession.userId))
      .where(before ? lt(authSession.createdAt, before) : undefined)
      .orderBy(desc(authSession.createdAt))
      .limit(limit);
    const now = Date.now();
    const data: DirectoryActivity[] = rows.map((row) => ({
      sessionId: row.sessionId,
      userId: row.userId,
      username: row.username,
      email: row.email,
      realm: row.realm,
      createdAt: row.createdAt.toISOString(),
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      active: row.expiresAt.getTime() > now,
    }));
    return c.json({ data });
  });

  app.get("/:userId", async (c) => {
    const userId = c.req.param("userId");
    const [user] = await loadDirectoryUsers(db, userId);
    if (!user) return c.json(fail("NOT_FOUND", "Account not found"), 404);
    const currentSession = c.get("identity").sessionId;
    const [sessions, passkeys, grants, memberships] = await Promise.all([
      db
        .select()
        .from(authSession)
        .where(eq(authSession.userId, userId))
        .orderBy(desc(authSession.updatedAt)),
      db
        .select()
        .from(authPasskey)
        .where(eq(authPasskey.userId, userId))
        .orderBy(desc(authPasskey.createdAt)),
      loadGrants(db, userId),
      db
        .select({
          slug: authTenant.slug,
          name: authTenant.name,
          role: authTenantMember.role,
        })
        .from(authTenantMember)
        .innerJoin(authTenant, eq(authTenant.id, authTenantMember.tenantId))
        .where(eq(authTenantMember.userId, userId))
        .orderBy(authTenant.name),
    ]);
    const data: DirectoryUserDetail = {
      user,
      sessions: sessions.map((row) => ({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        ipAddress: row.ipAddress,
        userAgent: row.userAgent,
        current: row.id === currentSession,
      })),
      passkeys: passkeys.map((row) => ({
        id: row.id,
        name: row.name,
        deviceType: row.deviceType,
        backedUp: row.backedUp,
        createdAt: row.createdAt?.toISOString() ?? null,
      })),
      grants,
      memberships,
    };
    return c.json({ data });
  });

  // Ending every session is not enough: remember-me grants never expire and a
  // trusted device skips the second factor, so both go too. Sessions are plain
  // `auth_session` rows (no secondary storage, no cookie cache), so deleting
  // them ends them. The caller keeps their own cookie session, which is what
  // holds them in this console.
  app.delete("/:userId/sessions", async (c) => {
    const userId = c.req.param("userId");
    const result = await db.transaction(async (tx) => {
      const sessions = await tx
        .delete(authSession)
        .where(
          and(
            eq(authSession.userId, userId),
            ne(authSession.id, c.get("identity").sessionId),
          ),
        )
        .returning({ id: authSession.id });
      const grants = await tx
        .update(authOauthRefreshToken)
        .set({ revoked: new Date() })
        .where(
          and(
            eq(authOauthRefreshToken.userId, userId),
            isNull(authOauthRefreshToken.revoked),
          ),
        )
        .returning({ id: authOauthRefreshToken.id });
      await tx
        .delete(authOauthAccessToken)
        .where(eq(authOauthAccessToken.userId, userId));
      const devices = await tx
        .delete(authVerification)
        .where(
          and(
            like(authVerification.identifier, "trust-device-%"),
            eq(authVerification.value, userId),
          ),
        )
        .returning({ id: authVerification.id });
      return {
        revoked: sessions.length,
        grantsRevoked: grants.length,
        trustedDevicesForgotten: devices.length,
      };
    });
    return c.json({ data: result });
  });

  app.delete("/:userId/sessions/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (sessionId === c.get("identity").sessionId) {
      return c.json(
        fail("INVALID_INPUT", "This is the session you are using"),
        400,
      );
    }
    const removed = await db
      .delete(authSession)
      .where(
        and(
          eq(authSession.id, sessionId),
          eq(authSession.userId, c.req.param("userId")),
        ),
      )
      .returning({ id: authSession.id });
    if (removed.length === 0) {
      return c.json(fail("NOT_FOUND", "Session not found"), 404);
    }
    return c.json({ data: { revoked: 1 } });
  });

  app.delete("/:userId/grants/:clientId", async (c) => {
    const userId = c.req.param("userId");
    const clientId = c.req.param("clientId");
    const revoked = await db.transaction(async (tx) => {
      const tokens = await tx
        .update(authOauthRefreshToken)
        .set({ revoked: new Date() })
        .where(
          and(
            eq(authOauthRefreshToken.userId, userId),
            eq(authOauthRefreshToken.clientId, clientId),
            isNull(authOauthRefreshToken.revoked),
          ),
        )
        .returning({ id: authOauthRefreshToken.id });
      await tx
        .delete(authOauthConsent)
        .where(
          and(
            eq(authOauthConsent.userId, userId),
            eq(authOauthConsent.clientId, clientId),
          ),
        );
      return tokens.length;
    });
    return c.json({ data: { revoked } });
  });
  return app;
}
