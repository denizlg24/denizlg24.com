import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  authAccount,
  authJwks,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
  users,
} from "@repo/cloud-core";
import { eq, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { vivadoHookRoutes, vivadoRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const TOKEN = "vivado-agent-token-0123456789abcdef";

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

describeDb("who may use /api/vivado", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: "vivado-routes-better-auth-secret-at-least-32-characters",
    trustedOrigins: [],
  });

  const seen: { call: string; authorization: string | null }[] = [];
  const agent = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      seen.push({
        call: `${request.method} ${pathname}${search}`,
        authorization: request.headers.get("authorization"),
      });
      return Response.json({ from: "agent" });
    },
  });
  const target = { url: `http://127.0.0.1:${agent.port}`, token: TOKEN };

  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    vivado: {
      hooks: vivadoHookRoutes({
        target,
        consoleBaseUrl: "https://forge.example.test",
        notifications: {
          dispatch: async () => ({ suppressed: false, deliveries: [] }),
        },
      }),
      relay: vivadoRoutes({ target }),
    },
  });

  let superCookie = "";
  let userCookie = "";

  async function seedUser(
    username: string,
    role: "superuser" | "user",
  ): Promise<string> {
    const id = crypto.randomUUID();
    const password = `${username}-password-123`;
    const hash = await Bun.password.hash(password, {
      algorithm: "argon2id",
      memoryCost: 65_536,
      timeCost: 3,
    });
    const now = new Date();
    await db.insert(authUser).values({
      id,
      createdAt: now,
      displayUsername: username,
      email: `${username}@example.com`,
      emailVerified: false,
      name: username,
      realm: "cloud",
      role: role === "superuser" ? "admin" : "user",
      status: "active",
      twoFactorEnabled: false,
      updatedAt: now,
      username,
    });
    await db.insert(authAccount).values({
      id: `credential:${id}`,
      accountId: id,
      createdAt: now,
      issuer: CREDENTIAL_ACCOUNT_ISSUER,
      password: hash,
      providerId: "credential",
      updatedAt: now,
      userId: id,
    });
    await db.insert(users).values({
      id,
      createdAt: now,
      email: `${username}@example.com`,
      passwordHash: hash,
      role,
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username,
    });
    const signIn = await auth.api.signInUsername({
      body: { password, username },
      returnHeaders: true,
    });
    await db
      .update(authUser)
      .set({ twoFactorEnabled: true })
      .where(eq(authUser.id, id));
    return cookieHeader(signIn.headers);
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${authSession}, ${authVerification}, ${authUser}, ${users}, ${authJwks} CASCADE`,
    );
    superCookie = await seedUser("vivado-owner", "superuser");
    userCookie = await seedUser("vivado-member", "user");
  });

  beforeEach(() => {
    seen.length = 0;
  });

  afterAll(async () => {
    agent.stop(true);
    // Suites that run later sign with another secret and would choke on ours.
    await db.execute(sql`TRUNCATE TABLE ${authJwks}`);
    await db.$client.end({ timeout: 5 });
  });

  test("a superuser reaches the agent, with the agent's token", async () => {
    const response = await app.request(`${API}/api/vivado/jobs?limit=5`, {
      headers: { cookie: superCookie },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ from: "agent" });
    expect(seen).toEqual([
      { call: "GET /jobs?limit=5", authorization: `Bearer ${TOKEN}` },
    ]);
  });

  test.each([
    ["GET", "/overview"],
    ["GET", "/jobs"],
    ["DELETE", "/projects/blinky"],
  ])("a signed-in user is refused %s %s", async (method, path) => {
    const response = await app.request(`${API}/api/vivado${path}`, {
      method,
      headers: { cookie: userCookie },
    });
    expect(response.status).toBe(403);
    expect(seen).toEqual([]);
  });

  test("the agent's own token does not open the relay", async () => {
    const response = await app.request(`${API}/api/vivado/overview`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(401);
    expect(seen).toEqual([]);
  });
});
