import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  authAccount,
  authUser,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
  users,
} from "@repo/cloud-core";
import {
  authAudience,
  authAudienceInvite,
  authJwks,
  authOauthClient,
  authOauthRefreshToken,
  authOauthResource,
  authPasskey,
  authSession,
  authTenant,
  authVerification,
} from "@repo/cloud-core/db/schema";
import {
  audienceSchema,
  directoryActivitySchema,
  directoryRevokedSchema,
  directoryUserDetailSchema,
  directoryUserSchema,
  inviteAudienceResultSchema,
  oauthClientCredentialsSchema,
  oauthClientListSchema,
  oauthClientSummarySchema,
  signInLinkDestinationSchema,
  tenantDetailSchema,
  trustedDevicesSummarySchema,
} from "@repo/schemas/cloud";
import { and, asc, eq, like, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "./better-auth";
import type { AuthMailer } from "./email";

/** Sign-in links need a mailer configured; nothing here reads the mail. */
const discardingMailer: AuthMailer = {
  async send() {},
};

const integrationUrl = process.env.CLOUD_AUTH_FLOW_TEST_DATABASE_URL;
const integrationTest = integrationUrl ? it : it.skip;

const AUTH_SECRET =
  "integration-better-auth-secret-that-is-at-least-32-characters";
const API = "https://api.denizlg24.com";
const ISSUER = `${API}/api/auth`;
const AUTH_APP = "https://auth.denizlg24.com";
const WEB = "https://denizlg24.com";
const WEB_CALLBACK = `${WEB}/auth/callback`;
const MCP = "https://mcp.denizlg24.com/mcp";
const STATUS = "https://status.denizlg24.com";
const MACROS = "https://macros.denizlg24.com";
const SPEECH = "http://localhost:3013";

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

const tokenSchema = z.object({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  expires_in: z.number(),
});
const redirectSchema = z.object({ redirect: z.literal(true), url: z.string() });
const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
const dataSchema = z.object({ data: z.unknown() });
const deletedSchema = z.object({
  clientId: z.string(),
  deleted: z.literal(true),
});

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .filter((cookie) => !/;\s*max-age=0(;|$)/i.test(cookie))
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

async function pkce() {
  const verifier = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64url");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return {
    verifier,
    challenge: Buffer.from(new Uint8Array(digest)).toString("base64url"),
  };
}

function basic(clientId: string, secret: string | null): string {
  if (secret === null) throw new Error(`${clientId} is a public client`);
  return `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;
}

async function data(response: Response): Promise<unknown> {
  return dataSchema.parse(await response.json()).data;
}

function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at index ${index}`);
  return item;
}

type Db = ReturnType<typeof createDb>;
type App = ReturnType<typeof createCloudApiApp>;
type Auth = ReturnType<typeof createCloudAuth>;

interface Account {
  id: string;
  username: string;
  email: string;
  password: string;
  /** One per sign-in, oldest first. */
  cookies: string[];
  /** The session id behind each cookie, same order. */
  sessionIds: string[];
  cookie: string;
}

interface Tenant {
  id: string;
  slug: string;
  name: string;
  resource: string;
  callback: string;
  developer: Account;
  client: { clientId: string; clientSecret: string | null };
  clientName: string;
}

interface Harness {
  db: Db;
  app: App;
  auth: Auth;
}

let harness: Harness | undefined;
let accountCounter = 0;

function h(): Harness {
  if (!harness) throw new Error("integration harness not initialised");
  return harness;
}

beforeAll(async () => {
  if (!integrationUrl) return;
  if (!new URL(integrationUrl).pathname.endsWith("_auth_test")) {
    throw new Error("Integration database name must end in _auth_test");
  }
  const db = createDb(integrationUrl, { max: 1 });
  await db.execute(
    sql`TRUNCATE TABLE ${authAudience}, ${authVerification}, ${authUser}, ${users}, ${authOauthClient}, ${authOauthResource}, ${authJwks}, ${authTenant} CASCADE`,
  );
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    mailer: discardingMailer,
    secret: AUTH_SECRET,
    trustedOrigins: [AUTH_APP],
    oauth: {
      authAppUrl: AUTH_APP,
      resources: {
        api: API,
        web: WEB,
        mcp: MCP,
        status: STATUS,
        macros: MACROS,
        speech: SPEECH,
      },
    },
  });
  const app = createCloudApiApp({
    auth,
    db,
    oauth: { issuer: ISSUER, audience: API, authAppUrl: AUTH_APP },
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [AUTH_APP],
  });
  harness = { db, app, auth };
});

afterAll(async () => {
  if (harness) await harness.db.$client.end({ timeout: 5 });
});

function request(path: string, init: RequestInit = {}) {
  return h().app.request(`${API}${path}`, init);
}

function call(method: string, path: string, cookie?: string, body?: unknown) {
  return request(path, {
    method,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(cookie === undefined ? {} : { Cookie: cookie }),
      Origin: AUTH_APP,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function tokenRequest(params: Record<string, string>, authorization?: string) {
  return request("/api/auth/oauth2/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: new URLSearchParams(params),
  });
}

/**
 * Seeds an account and signs it in `sessions` times before two-factor is
 * switched on, so every sign-in yields a fully authenticated session.
 */
async function seed(input: {
  prefix: string;
  realm: "cloud" | "public";
  superuser?: boolean;
  twoFactor?: boolean;
  sessions?: number;
}): Promise<Account> {
  const { db, auth } = h();
  accountCounter += 1;
  const username = `${input.prefix}${accountCounter}`;
  const email = `${username}@example.com`;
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
    email,
    emailVerified: true,
    name: username,
    realm: input.realm,
    role: input.superuser ? "admin" : "user",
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
  if (input.realm === "cloud") {
    await db.insert(users).values({
      id,
      createdAt: now,
      email,
      passwordHash: hash,
      role: input.superuser ? "superuser" : "user",
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username,
    });
  }
  const cookies: string[] = [];
  const sessionIds: string[] = [];
  for (let i = 0; i < (input.sessions ?? 1); i++) {
    const signIn = await auth.api.signInUsername({
      body: { password, username },
      headers: { "user-agent": `SeedAgent/${username}/${i}` },
      returnHeaders: true,
    });
    cookies.push(cookieHeader(signIn.headers));
    const rows = await db.query.authSession.findMany({
      columns: { id: true },
      where: eq(authSession.userId, id),
    });
    const fresh = rows.filter((row) => !sessionIds.includes(row.id));
    const [only] = fresh;
    if (fresh.length !== 1 || only === undefined) {
      throw new Error(
        `sign-in ${i} of ${username} made ${fresh.length} sessions`,
      );
    }
    sessionIds.push(only.id);
  }
  if (input.twoFactor ?? input.realm === "cloud") {
    await db
      .update(authUser)
      .set({ twoFactorEnabled: true })
      .where(eq(authUser.id, id));
  }
  const cookie = cookies[cookies.length - 1];
  if (cookie === undefined) throw new Error("no session was opened");
  return { id, username, email, password, cookies, sessionIds, cookie };
}

const seedOwner = (prefix: string, sessions = 1) =>
  seed({ prefix, realm: "cloud", superuser: true, sessions });

/** A tenant run by a public developer account, with one web client. */
async function seedTenant(owner: Account, slug: string): Promise<Tenant> {
  const developer = await seed({
    prefix: `${slug}dev`,
    realm: "public",
    twoFactor: true,
  });
  const name = `Tenant ${slug}`;
  const created = await call("POST", "/api/tenants", owner.cookie, {
    slug,
    name,
    signup: "open",
  });
  expect(created.status).toBe(201);
  const tenantId = z.object({ id: z.string() }).parse(await data(created)).id;
  expect(
    (
      await call("POST", `/api/tenants/${slug}/members`, owner.cookie, {
        account: developer.username,
        role: "owner",
      })
    ).status,
  ).toBe(201);
  const resource = `https://api.${slug}.example`;
  const callback = `https://app.${slug}.example/auth/callback`;
  expect(
    (
      await call("POST", `/api/tenants/${slug}/resources`, developer.cookie, {
        identifier: resource,
        name: `${name} API`,
      })
    ).status,
  ).toBe(201);
  const clientName = `${name} web`;
  const client = await call(
    "POST",
    `/api/tenants/${slug}/clients`,
    developer.cookie,
    {
      kind: "web",
      name: clientName,
      redirectUris: [callback],
      resources: [resource],
    },
  );
  expect(client.status).toBe(201);
  return {
    id: tenantId,
    slug,
    name,
    resource,
    callback,
    developer,
    client: oauthClientCredentialsSchema.parse(await data(client)),
    clientName,
  };
}

async function createClient(
  owner: Account,
  body:
    | {
        kind: "web" | "native";
        name: string;
        redirectUris: string[];
        resources: string[];
      }
    | { kind: "service"; name: string; resources: string[] },
) {
  const created = await call("POST", "/api/oauth/clients", owner.cookie, body);
  expect(created.status).toBe(201);
  return oauthClientCredentialsSchema.parse(await data(created));
}

async function registerDynamicClient(): Promise<string> {
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude Code",
      redirect_uris: ["http://localhost:33418/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(registration.status).toBe(201);
  return z.object({ client_id: z.string() }).parse(await registration.json())
    .client_id;
}

async function listClients(owner: Account) {
  const listed = await call("GET", "/api/oauth/clients", owner.cookie);
  expect(listed.status).toBe(200);
  return oauthClientListSchema.parse(await data(listed));
}

async function listedClient(owner: Account, clientId: string) {
  return (await listClients(owner)).clients.find(
    (client) => client.clientId === clientId,
  );
}

/** A superuser's grant on a trusted first-party web client: no consent step. */
async function firstPartyGrant(
  account: Account,
  client: { clientId: string; clientSecret: string | null },
  redirectUri = WEB_CALLBACK,
) {
  const flow = await pkce();
  const authorize = await request(
    `/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: redirectUri,
      scope: "openid offline_access",
      resource: WEB,
      state: "web-state",
      code_challenge: flow.challenge,
      code_challenge_method: "S256",
    })}`,
    { headers: { Cookie: account.cookie } },
  );
  expect(authorize.status).toBe(302);
  const callback = new URL(authorize.headers.get("Location") ?? "");
  expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
  const exchanged = await tokenRequest(
    {
      grant_type: "authorization_code",
      code: callback.searchParams.get("code") ?? "",
      code_verifier: flow.verifier,
      redirect_uri: redirectUri,
      resource: WEB,
    },
    basic(client.clientId, client.clientSecret),
  );
  expect(exchanged.status).toBe(200);
  const tokens = tokenSchema.parse(await exchanged.json());
  if (tokens.refresh_token === undefined) {
    throw new Error("first-party grant carried no refresh token");
  }
  return tokens.refresh_token;
}

function firstPartyRefresh(
  client: { clientId: string; clientSecret: string | null },
  refreshToken: string,
) {
  return tokenRequest(
    { grant_type: "refresh_token", refresh_token: refreshToken, resource: WEB },
    basic(client.clientId, client.clientSecret),
  );
}

/**
 * Signs an account in to a tenant's web client. `scope` without
 * offline_access leaves only the consent behind; `exchange: false` skips the
 * token request altogether.
 */
async function tenantGrant(
  account: Account,
  tenant: Tenant,
  options: { expectConsent: boolean; offline?: boolean; exchange?: boolean },
): Promise<{ refreshToken: string | undefined; consentAsked: boolean }> {
  const flow = await pkce();
  const authorize = await request(
    `/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: tenant.client.clientId,
      redirect_uri: tenant.callback,
      scope: options.offline === false ? "openid" : "openid offline_access",
      resource: tenant.resource,
      state: "tenant-state",
      code_challenge: flow.challenge,
      code_challenge_method: "S256",
    })}`,
    { headers: { Cookie: account.cookie } },
  );
  expect(authorize.status).toBe(302);
  const location = new URL(authorize.headers.get("Location") ?? "");
  const consentAsked = location.pathname === "/consent";
  expect(consentAsked).toBe(options.expectConsent);
  let callback = location;
  if (consentAsked) {
    const consent = await call(
      "POST",
      "/api/auth/oauth2/consent",
      account.cookie,
      { accept: true, oauth_query: location.search.slice(1) },
    );
    expect(consent.status).toBe(200);
    callback = new URL(redirectSchema.parse(await consent.json()).url);
  }
  expect(`${callback.origin}${callback.pathname}`).toBe(tenant.callback);
  if (options.exchange === false) {
    return { refreshToken: undefined, consentAsked };
  }
  const exchanged = await tokenRequest(
    {
      grant_type: "authorization_code",
      code: callback.searchParams.get("code") ?? "",
      code_verifier: flow.verifier,
      redirect_uri: tenant.callback,
      resource: tenant.resource,
    },
    basic(tenant.client.clientId, tenant.client.clientSecret),
  );
  expect(exchanged.status).toBe(200);
  return {
    refreshToken: tokenSchema.parse(await exchanged.json()).refresh_token,
    consentAsked,
  };
}

function tenantRefresh(tenant: Tenant, refreshToken: string) {
  return tokenRequest(
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      resource: tenant.resource,
    },
    basic(tenant.client.clientId, tenant.client.clientSecret),
  );
}

async function expectError(response: Response, status: number) {
  expect(response.status).toBe(status);
  return errorSchema.parse(await response.json()).error;
}

function expectRefused(response: Response) {
  expect([401, 403]).toContain(response.status);
}

async function publicClientName(clientId: string) {
  const response = await request(
    `/api/public/clients/${encodeURIComponent(clientId)}`,
  );
  expect(response.status).toBe(200);
  return z
    .object({ client_name: z.string().optional() })
    .parse(await response.json()).client_name;
}

/** Whether a cookie still authenticates, through the route its realm uses. */
async function authenticates(cookie: string, realm: "cloud" | "public") {
  const response = await request(
    realm === "cloud" ? "/api/me" : "/api/account/apps",
    { headers: { Accept: "application/json", Cookie: cookie } },
  );
  if (response.status !== 200 && response.status !== 401) {
    throw new Error(`unexpected ${response.status} probing a session`);
  }
  return response.status === 200;
}

async function directoryDetail(caller: Account, userId: string) {
  const response = await call("GET", `/api/directory/${userId}`, caller.cookie);
  expect(response.status).toBe(200);
  return directoryUserDetailSchema.parse(await data(response));
}

async function activity(caller: Account, query: string) {
  const response = await call(
    "GET",
    `/api/directory/activity${query}`,
    caller.cookie,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  return z.array(directoryActivitySchema).parse(await data(response));
}

const path = (clientId: string) =>
  `/api/oauth/clients/${encodeURIComponent(clientId)}`;

describe("PATCH /api/oauth/clients/:clientId", () => {
  integrationTest(
    "refuses an empty body and invalid fields with 400",
    async () => {
      const owner = await seedOwner("pinv");
      const client = await createClient(owner, {
        kind: "web",
        name: "Validation web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const before = await listedClient(owner, client.clientId);
      for (const body of [
        {},
        { name: "" },
        { name: "   " },
        { name: "x".repeat(101) },
        { redirectUris: [] },
        { redirectUris: ["not a url"] },
        { resources: [] },
        { resources: ["not a url"] },
        { disabled: "yes" },
      ]) {
        await expectError(
          await call("PATCH", path(client.clientId), owner.cookie, body),
          400,
        );
      }
      expect(await listedClient(owner, client.clientId)).toEqual(before);
    },
    60_000,
  );

  integrationTest(
    "answers 404 for an unknown client id",
    async () => {
      const owner = await seedOwner("punk");
      await expectError(
        await call("PATCH", path("no-such-client"), owner.cookie, {
          name: "Ghost",
        }),
        404,
      );
    },
    60_000,
  );

  integrationTest(
    "never addresses a tenant's client and leaves it untouched",
    async () => {
      const owner = await seedOwner("pten");
      const tenant = await seedTenant(owner, "patchten");
      await expectError(
        await call("PATCH", path(tenant.client.clientId), owner.cookie, {
          name: "Hijacked",
        }),
        404,
      );
      await expectError(
        await call("PATCH", path(tenant.client.clientId), owner.cookie, {
          disabled: true,
        }),
        404,
      );
      // Still enabled and still named as its tenant named it.
      expect(await publicClientName(tenant.client.clientId)).toBe(
        tenant.clientName,
      );
    },
    60_000,
  );

  integrationTest(
    "renames a client and returns its updated summary",
    async () => {
      const owner = await seedOwner("pname");
      const client = await createClient(owner, {
        kind: "web",
        name: "Old name",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const before = await listedClient(owner, client.clientId);
      if (!before) throw new Error("created client is not listed");
      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          name: "New name",
        },
      );
      expect(response.status).toBe(200);
      const summary = oauthClientSummarySchema.parse(await data(response));
      expect(summary).toEqual({ ...before, name: "New name" });
      expect(await listedClient(owner, client.clientId)).toEqual(summary);
    },
    60_000,
  );

  integrationTest(
    "replaces a web client's redirect list, and authorize follows it",
    async () => {
      const owner = await seedOwner("predw");
      const client = await createClient(owner, {
        kind: "web",
        name: "Redirect web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const replacement = [
        `${WEB}/auth/v2/callback`,
        `${WEB}/auth/v3/callback`,
      ];
      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          redirectUris: replacement,
        },
      );
      expect(response.status).toBe(200);
      expect(
        [
          ...oauthClientSummarySchema.parse(await data(response)).redirectUris,
        ].sort(),
      ).toEqual([...replacement].sort());
      expect(
        [
          ...((await listedClient(owner, client.clientId))?.redirectUris ?? []),
        ].sort(),
      ).toEqual([...replacement].sort());
      const refreshToken = await firstPartyGrant(
        owner,
        client,
        `${WEB}/auth/v2/callback`,
      );
      expect(refreshToken.length).toBeGreaterThan(0);
    },
    60_000,
  );

  integrationTest(
    "replaces a native client's redirect list",
    async () => {
      const owner = await seedOwner("predn");
      const client = await createClient(owner, {
        kind: "native",
        name: "Redirect native",
        redirectUris: ["http://127.0.0.1/callback"],
        resources: [WEB],
      });
      const replacement = ["http://127.0.0.1/other", "http://localhost/"];
      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          redirectUris: replacement,
        },
      );
      expect(response.status).toBe(200);
      expect(
        [
          ...((await listedClient(owner, client.clientId))?.redirectUris ?? []),
        ].sort(),
      ).toEqual([...replacement].sort());
    },
    60_000,
  );

  integrationTest(
    "refuses redirect URIs on a service client",
    async () => {
      const owner = await seedOwner("preds");
      const client = await createClient(owner, {
        kind: "service",
        name: "Redirect service",
        resources: [API],
      });
      const before = await listedClient(owner, client.clientId);
      await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          redirectUris: [WEB_CALLBACK],
        }),
        400,
      );
      expect(await listedClient(owner, client.clientId)).toEqual(before);
    },
    60_000,
  );

  integrationTest(
    "replaces a client's resources, and client_credentials follows the new list",
    async () => {
      const owner = await seedOwner("pres");
      const client = await createClient(owner, {
        kind: "service",
        name: "Resource service",
        resources: [API],
      });
      const mint = (resource: string) =>
        tokenRequest(
          { grant_type: "client_credentials", resource, scope: "superuser" },
          basic(client.clientId, client.clientSecret),
        );
      expect((await mint(API)).status).toBe(200);
      expect((await mint(STATUS)).ok).toBe(false);

      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          resources: [WEB, STATUS],
        },
      );
      expect(response.status).toBe(200);
      expect(
        [
          ...oauthClientSummarySchema.parse(await data(response)).resources,
        ].sort(),
      ).toEqual([WEB, STATUS].sort());
      expect(
        [
          ...((await listedClient(owner, client.clientId))?.resources ?? []),
        ].sort(),
      ).toEqual([WEB, STATUS].sort());
      expect((await mint(STATUS)).status).toBe(200);
      expect((await mint(API)).ok).toBe(false);
    },
    60_000,
  );

  integrationTest(
    "accepts every first-party resource the list advertises",
    async () => {
      const owner = await seedOwner("presall");
      const client = await createClient(owner, {
        kind: "service",
        name: "All resources",
        resources: [API],
      });
      const advertised = (await listClients(owner)).resources.map(
        (resource) => resource.identifier,
      );
      expect(advertised.length).toBeGreaterThan(0);
      const chosen = advertised.slice(0, 10);
      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          resources: chosen,
        },
      );
      expect(response.status).toBe(200);
      expect(
        [
          ...((await listedClient(owner, client.clientId))?.resources ?? []),
        ].sort(),
      ).toEqual([...chosen].sort());
    },
    60_000,
  );

  integrationTest(
    "refuses an unknown resource and names it",
    async () => {
      const owner = await seedOwner("presunk");
      const client = await createClient(owner, {
        kind: "web",
        name: "Unknown resource",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const unknown = "https://unknown.example/api";
      const error = await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          resources: [WEB, unknown],
        }),
        400,
      );
      expect(error.message).toContain(unknown);
      expect((await listedClient(owner, client.clientId))?.resources).toEqual([
        WEB,
      ]);
    },
    60_000,
  );

  integrationTest(
    "refuses a tenant's resource on a first-party client and names it",
    async () => {
      const owner = await seedOwner("presten");
      const tenant = await seedTenant(owner, "patchres");
      const client = await createClient(owner, {
        kind: "web",
        name: "Tenant resource",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const error = await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          resources: [tenant.resource],
        }),
        400,
      );
      expect(error.message).toContain(tenant.resource);
      expect((await listedClient(owner, client.clientId))?.resources).toEqual([
        WEB,
      ]);
    },
    60_000,
  );

  integrationTest(
    "lets a dynamically registered client change only disabled",
    async () => {
      const owner = await seedOwner("pdyn");
      const clientId = await registerDynamicClient();
      const before = await listedClient(owner, clientId);
      expect(before?.kind).toBe("dynamic");
      for (const body of [
        { name: "Renamed" },
        { redirectUris: ["http://localhost:4000/callback"] },
        { resources: [MCP] },
        { name: "Renamed", disabled: true },
      ]) {
        await expectError(
          await call("PATCH", path(clientId), owner.cookie, body),
          400,
        );
      }
      expect(await listedClient(owner, clientId)).toEqual(before);

      const disabled = await call("PATCH", path(clientId), owner.cookie, {
        disabled: true,
      });
      expect(disabled.status).toBe(200);
      expect(
        oauthClientSummarySchema.parse(await data(disabled)).disabled,
      ).toBe(true);
      expect((await listedClient(owner, clientId))?.disabled).toBe(true);
      const enabled = await call("PATCH", path(clientId), owner.cookie, {
        disabled: false,
      });
      expect(enabled.status).toBe(200);
      expect((await listedClient(owner, clientId))?.disabled).toBe(false);
    },
    60_000,
  );

  integrationTest(
    "disabling revokes the client's refresh tokens; re-enabling clears the flag",
    async () => {
      const owner = await seedOwner("pdis");
      const client = await createClient(owner, {
        kind: "web",
        name: "Disable web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const refreshToken = await firstPartyGrant(owner, client);
      expect((await listedClient(owner, client.clientId))?.activeGrants).toBe(
        1,
      );

      const disabled = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          disabled: true,
        },
      );
      expect(disabled.status).toBe(200);
      const summary = oauthClientSummarySchema.parse(await data(disabled));
      expect(summary.disabled).toBe(true);
      expect(summary.activeGrants).toBe(0);
      const listed = await listedClient(owner, client.clientId);
      expect(listed?.disabled).toBe(true);
      expect(listed?.activeGrants).toBe(0);

      const enabled = await call("PATCH", path(client.clientId), owner.cookie, {
        disabled: false,
      });
      expect(enabled.status).toBe(200);
      expect(oauthClientSummarySchema.parse(await data(enabled)).disabled).toBe(
        false,
      );
      expect((await listedClient(owner, client.clientId))?.disabled).toBe(
        false,
      );
      // The tokens revoked while disabled stay revoked.
      expect((await firstPartyRefresh(client, refreshToken)).ok).toBe(false);
    },
    60_000,
  );

  integrationTest(
    "is refused without a session and for a non-superuser",
    async () => {
      const owner = await seedOwner("pauth");
      const member = await seed({ prefix: "pmember", realm: "cloud" });
      const client = await createClient(owner, {
        kind: "web",
        name: "Guarded web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      expectRefused(
        await call("PATCH", path(client.clientId), undefined, { name: "Nope" }),
      );
      expectRefused(
        await call("PATCH", path(client.clientId), member.cookie, {
          name: "Nope",
        }),
      );
      expect((await listedClient(owner, client.clientId))?.name).toBe(
        "Guarded web",
      );
    },
    60_000,
  );
});

describe("DELETE /api/oauth/clients/:clientId", () => {
  integrationTest(
    "deletes a first-party client and kills its refresh tokens",
    async () => {
      const owner = await seedOwner("cdel");
      const client = await createClient(owner, {
        kind: "web",
        name: "Doomed web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const refreshToken = await firstPartyGrant(owner, client);
      expect((await firstPartyRefresh(client, refreshToken)).status).toBe(200);
      const rotated = await firstPartyGrant(owner, client);

      const response = await call(
        "DELETE",
        path(client.clientId),
        owner.cookie,
      );
      expect(response.status).toBe(200);
      expect(deletedSchema.parse(await data(response))).toEqual({
        clientId: client.clientId,
        deleted: true,
      });
      expect(await listedClient(owner, client.clientId)).toBeUndefined();
      expect((await firstPartyRefresh(client, rotated)).ok).toBe(false);
    },
    60_000,
  );

  integrationTest(
    "answers 404 for an unknown client id",
    async () => {
      const owner = await seedOwner("cdelunk");
      await expectError(
        await call("DELETE", path("no-such-client"), owner.cookie),
        404,
      );
    },
    60_000,
  );

  integrationTest(
    "answers 404 for a tenant's client and leaves it in place",
    async () => {
      const owner = await seedOwner("cdelten");
      const tenant = await seedTenant(owner, "deleteten");
      await expectError(
        await call("DELETE", path(tenant.client.clientId), owner.cookie),
        404,
      );
      expect(await publicClientName(tenant.client.clientId)).toBe(
        tenant.clientName,
      );
      const stillThere = await h().db.query.authOauthClient.findFirst({
        columns: { clientId: true },
        where: eq(authOauthClient.clientId, tenant.client.clientId),
      });
      expect(stillThere?.clientId).toBe(tenant.client.clientId);
    },
    60_000,
  );

  integrationTest(
    "is refused without a session and for a non-superuser",
    async () => {
      const owner = await seedOwner("cdelauth");
      const member = await seed({ prefix: "cdelmember", realm: "cloud" });
      const client = await createClient(owner, {
        kind: "service",
        name: "Guarded service",
        resources: [API],
      });
      expectRefused(await call("DELETE", path(client.clientId)));
      expectRefused(await call("DELETE", path(client.clientId), member.cookie));
      expect(await listedClient(owner, client.clientId)).toBeDefined();
    },
    60_000,
  );
});

describe("/api/directory", () => {
  integrationTest(
    "refuses non-superusers on every directory route with 403",
    async () => {
      const owner = await seedOwner("dguard");
      const member = await seed({ prefix: "dguardmember", realm: "cloud" });
      const outsider = await seed({ prefix: "dguardpublic", realm: "public" });
      const target = await seed({ prefix: "dguardtarget", realm: "public" });
      const client = await createClient(owner, {
        kind: "web",
        name: "Directory guard",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const routes: Array<[string, string]> = [
        ["GET", "/api/directory"],
        ["GET", "/api/directory/activity"],
        ["GET", `/api/directory/${target.id}`],
        ["DELETE", `/api/directory/${target.id}/sessions`],
        [
          "DELETE",
          `/api/directory/${target.id}/sessions/${nth(target.sessionIds, 0)}`,
        ],
        ["DELETE", `/api/directory/${target.id}/grants/${client.clientId}`],
      ];
      for (const caller of [member, outsider]) {
        for (const [method, route] of routes) {
          const response = await call(method, route, caller.cookie);
          expect({ method, route, status: response.status }).toEqual({
            method,
            route,
            status: 403,
          });
        }
      }
      for (const [method, route] of routes) {
        expectRefused(await call(method, route));
      }
      // Nothing above ended the target's session.
      expect(await authenticates(target.cookie, "public")).toBe(true);
    },
    60_000,
  );

  describe("GET /activity", () => {
    integrationTest(
      "is the sign-in log, not a user lookup, and is never cached",
      async () => {
        const owner = await seedOwner("act");
        const rows = await activity(owner, "");
        expect(rows.map((row) => row.sessionId)).toContain(
          nth(owner.sessionIds, 0),
        );
      },
      60_000,
    );

    integrationTest(
      "lists sessions newest first with the account and the session's client details",
      async () => {
        const owner = await seedOwner("actorder");
        const subject = await seed({ prefix: "actsubject", realm: "public" });
        const db = h().db;
        // Fixed, distant timestamps so nothing else in the log interleaves.
        const at = (hour: number) => new Date(Date.UTC(2001, 0, 1, hour, 0, 0));
        const fixtures = [
          { id: `act-${subject.id}-0`, createdAt: at(0), expired: true },
          { id: `act-${subject.id}-1`, createdAt: at(1), expired: false },
          { id: `act-${subject.id}-2`, createdAt: at(2), expired: false },
        ];
        for (const fixture of fixtures) {
          await db.insert(authSession).values({
            id: fixture.id,
            token: `token-${fixture.id}`,
            userId: subject.id,
            createdAt: fixture.createdAt,
            updatedAt: fixture.createdAt,
            expiresAt: fixture.expired
              ? new Date(Date.now() - 60_000)
              : new Date(Date.now() + 86_400_000),
            ipAddress: "203.0.113.7",
            userAgent: `FixtureAgent/${fixture.id}`,
          });
        }

        const window = await activity(
          owner,
          `?before=${encodeURIComponent(at(3).toISOString())}`,
        );
        const mine = window.filter((row) => row.userId === subject.id);
        expect(mine.map((row) => row.sessionId)).toEqual([
          nth(fixtures, 2).id,
          nth(fixtures, 1).id,
          nth(fixtures, 0).id,
        ]);
        for (const row of mine) {
          const fixture = fixtures.find((entry) => entry.id === row.sessionId);
          if (!fixture) throw new Error(`unexpected ${row.sessionId}`);
          expect(row).toEqual({
            sessionId: fixture.id,
            userId: subject.id,
            username: subject.username,
            email: subject.email,
            realm: "public",
            createdAt: row.createdAt,
            ipAddress: "203.0.113.7",
            userAgent: `FixtureAgent/${fixture.id}`,
            active: !fixture.expired,
          });
          expect(Date.parse(row.createdAt)).toBe(fixture.createdAt.getTime());
        }
      },
      60_000,
    );

    integrationTest(
      "returns only sessions created strictly before `before`",
      async () => {
        const owner = await seedOwner("actbefore");
        const subject = await seed({ prefix: "actbeforesub", realm: "public" });
        const at = (minute: number) =>
          new Date(Date.UTC(2002, 5, 15, 12, minute, 0));
        for (const minute of [0, 10, 20]) {
          await h()
            .db.insert(authSession)
            .values({
              id: `before-${subject.id}-${minute}`,
              token: `token-before-${subject.id}-${minute}`,
              userId: subject.id,
              createdAt: at(minute),
              updatedAt: at(minute),
              expiresAt: new Date(Date.now() + 86_400_000),
            });
        }
        const rows = await activity(
          owner,
          `?before=${encodeURIComponent(at(20).toISOString())}`,
        );
        for (const row of rows) {
          expect(Date.parse(row.createdAt)).toBeLessThan(at(20).getTime());
        }
        expect(
          rows
            .filter((row) => row.userId === subject.id)
            .map((row) => row.sessionId),
        ).toEqual([`before-${subject.id}-10`, `before-${subject.id}-0`]);

        const limited = await activity(
          owner,
          `?limit=1&before=${encodeURIComponent(at(20).toISOString())}`,
        );
        expect(limited.map((row) => row.sessionId)).toEqual([
          `before-${subject.id}-10`,
        ]);
      },
      60_000,
    );

    integrationTest(
      "honours limit and defaults to 100, newest first throughout",
      async () => {
        const owner = await seedOwner("actlimit");
        const subject = await seed({ prefix: "actlimitsub", realm: "public" });
        const base = Date.UTC(2003, 2, 1);
        await h()
          .db.insert(authSession)
          .values(
            Array.from({ length: 101 }, (_, i) => ({
              id: `bulk-${subject.id}-${i}`,
              token: `token-bulk-${subject.id}-${i}`,
              userId: subject.id,
              createdAt: new Date(base + i * 1000),
              updatedAt: new Date(base + i * 1000),
              expiresAt: new Date(Date.now() + 86_400_000),
            })),
          );
        const [{ total } = { total: 0 }] = await h()
          .db.select({ total: sql<number>`count(*)::int` })
          .from(authSession);
        expect(total).toBeGreaterThan(101);

        const two = await activity(owner, "?limit=2");
        expect(two).toHaveLength(2);
        const one = await activity(owner, "?limit=1");
        expect(one).toHaveLength(1);

        const fallback = await activity(owner, "");
        expect(fallback).toHaveLength(100);
        const times = fallback.map((row) => Date.parse(row.createdAt));
        expect(times).toEqual([...times].sort((a, b) => b - a));

        const max = await activity(owner, "?limit=500");
        expect(max).toHaveLength(Math.min(500, total));
        const maxTimes = max.map((row) => Date.parse(row.createdAt));
        expect(maxTimes).toEqual([...maxTimes].sort((a, b) => b - a));
      },
      60_000,
    );

    integrationTest(
      "refuses an out-of-range limit or a malformed before with 400",
      async () => {
        const owner = await seedOwner("actbad");
        for (const query of [
          "?limit=0",
          "?limit=501",
          "?limit=abc",
          "?limit=-1",
          "?limit=1.5",
          "?before=not-a-date",
        ]) {
          const response = await call(
            "GET",
            `/api/directory/activity${query}`,
            owner.cookie,
          );
          expect({ query, status: response.status }).toEqual({
            query,
            status: 400,
          });
          errorSchema.parse(await response.json());
        }
      },
      60_000,
    );
  });

  describe("GET /:userId", () => {
    integrationTest(
      "carries the same user row as the directory list, uncached",
      async () => {
        const owner = await seedOwner("detrow");
        const subject = await seed({ prefix: "detrowsub", realm: "public" });
        const list = await call("GET", "/api/directory", owner.cookie);
        expect(list.status).toBe(200);
        const row = z
          .array(directoryUserSchema)
          .parse(await data(list))
          .find((entry) => entry.id === subject.id);
        if (!row) throw new Error("subject missing from the directory");

        const response = await call(
          "GET",
          `/api/directory/${subject.id}`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toContain("no-store");
        const detail = directoryUserDetailSchema.parse(await data(response));
        expect(detail.user).toEqual(row);
      },
      60_000,
    );

    integrationTest(
      "answers 404 for an unknown account",
      async () => {
        const owner = await seedOwner("det404");
        await expectError(
          await call(
            "GET",
            `/api/directory/${crypto.randomUUID()}`,
            owner.cookie,
          ),
          404,
        );
      },
      60_000,
    );

    integrationTest(
      "marks only the caller's own session as current",
      async () => {
        const owner = await seedOwner("detcur", 3);
        const subject = await seed({
          prefix: "detcursub",
          realm: "public",
          sessions: 2,
        });

        const self = await directoryDetail(owner, owner.id);
        expect([...self.sessions.map((s) => s.id)].sort()).toEqual(
          [...owner.sessionIds].sort(),
        );
        expect(self.sessions.filter((s) => s.current).map((s) => s.id)).toEqual(
          [nth(owner.sessionIds, 2)],
        );

        const other = await directoryDetail(owner, subject.id);
        expect([...other.sessions.map((s) => s.id)].sort()).toEqual(
          [...subject.sessionIds].sort(),
        );
        expect(other.sessions.every((s) => s.current === false)).toBe(true);
        const agents = other.sessions.map((s) => s.userAgent).sort();
        expect(agents).toEqual([
          `SeedAgent/${subject.username}/0`,
          `SeedAgent/${subject.username}/1`,
        ]);
      },
      60_000,
    );

    integrationTest(
      "lists the account's passkeys",
      async () => {
        const owner = await seedOwner("detpk");
        const subject = await seed({ prefix: "detpksub", realm: "public" });
        const other = await seed({ prefix: "detpkother", realm: "public" });
        const keys = [
          {
            id: `pk-a-${subject.id}`,
            name: "Laptop",
            deviceType: "multiDevice",
            backedUp: true,
          },
          {
            id: `pk-b-${subject.id}`,
            name: "YubiKey",
            deviceType: "singleDevice",
            backedUp: false,
          },
        ];
        for (const key of keys) {
          await h()
            .db.insert(authPasskey)
            .values({
              id: key.id,
              name: key.name,
              publicKey: `public-${key.id}`,
              userId: subject.id,
              credentialID: `credential-${key.id}`,
              counter: 0,
              deviceType: key.deviceType,
              backedUp: key.backedUp,
            });
        }
        await h()
          .db.insert(authPasskey)
          .values({
            id: `pk-${other.id}`,
            name: "Not theirs",
            publicKey: `public-pk-${other.id}`,
            userId: other.id,
            credentialID: `credential-pk-${other.id}`,
            counter: 0,
            deviceType: "multiDevice",
            backedUp: true,
          });

        const detail = await directoryDetail(owner, subject.id);
        expect(
          detail.passkeys
            .map(({ id, name, deviceType, backedUp }) => ({
              id,
              name,
              deviceType,
              backedUp,
            }))
            .sort((a, b) => a.id.localeCompare(b.id)),
        ).toEqual(keys);
        expect(detail.user.passkeys).toBe(2);
      },
      60_000,
    );

    integrationTest(
      "lists one grant per client with token counts, consent and the tenant's name",
      async () => {
        const startedAt = Date.now();
        const owner = await seedOwner("detgr");
        const tenant = await seedTenant(owner, "detailgrants");
        const subject = await seed({ prefix: "detgrsub", realm: "public" });
        await tenantGrant(subject, tenant, { expectConsent: true });
        await tenantGrant(subject, tenant, { expectConsent: false });
        await tenantGrant(subject, tenant, { expectConsent: false });
        // One of the three expires: it is no longer an active token.
        const rows = await h().db.query.authOauthRefreshToken.findMany({
          columns: { id: true },
          where: and(
            eq(authOauthRefreshToken.userId, subject.id),
            eq(authOauthRefreshToken.clientId, tenant.client.clientId),
          ),
          orderBy: asc(authOauthRefreshToken.createdAt),
        });
        expect(rows).toHaveLength(3);
        const [oldest] = rows;
        if (!oldest) throw new Error("no refresh token rows");
        await h()
          .db.update(authOauthRefreshToken)
          .set({ expiresAt: new Date(Date.now() - 60_000) })
          .where(eq(authOauthRefreshToken.id, oldest.id));

        const grantee = await seedOwner("detgrowner");
        const web = await createClient(owner, {
          kind: "web",
          name: "Grant web",
          redirectUris: [WEB_CALLBACK],
          resources: [WEB],
        });
        await firstPartyGrant(grantee, web);

        const subjectDetail = await directoryDetail(owner, subject.id);
        expect(subjectDetail.grants).toHaveLength(1);
        const [tenantEntry] = subjectDetail.grants;
        expect(tenantEntry).toEqual({
          clientId: tenant.client.clientId,
          clientName: tenant.clientName,
          app: tenant.name,
          activeTokens: 2,
          lastIssuedAt: tenantEntry?.lastIssuedAt ?? null,
          consented: true,
        });
        expect(
          Date.parse(tenantEntry?.lastIssuedAt ?? ""),
        ).toBeGreaterThanOrEqual(startedAt - 1000);

        const granteeDetail = await directoryDetail(owner, grantee.id);
        const webEntry = granteeDetail.grants.find(
          (grant) => grant.clientId === web.clientId,
        );
        expect(webEntry?.clientName).toBe("Grant web");
        expect(webEntry?.app).toBeNull();
        expect(webEntry?.activeTokens).toBe(1);
        expect(Date.parse(webEntry?.lastIssuedAt ?? "")).toBeGreaterThanOrEqual(
          startedAt - 1000,
        );
        expect(granteeDetail.grants.map((g) => g.clientId)).not.toContain(
          tenant.client.clientId,
        );
      },
      90_000,
    );

    integrationTest(
      "lists a consent with no tokens as a grant with zero active tokens",
      async () => {
        const owner = await seedOwner("detcons");
        const tenant = await seedTenant(owner, "detailconsent");
        const subject = await seed({ prefix: "detconssub", realm: "public" });
        await tenantGrant(subject, tenant, {
          expectConsent: true,
          offline: false,
          exchange: false,
        });
        const detail = await directoryDetail(owner, subject.id);
        expect(detail.grants).toEqual([
          {
            clientId: tenant.client.clientId,
            clientName: tenant.clientName,
            app: tenant.name,
            activeTokens: 0,
            lastIssuedAt: null,
            consented: true,
          },
        ]);
      },
      60_000,
    );

    integrationTest(
      "lists the tenants the account is a member of",
      async () => {
        const owner = await seedOwner("detmem");
        const tenant = await seedTenant(owner, "detailmember");
        const detail = await directoryDetail(owner, tenant.developer.id);
        expect(detail.memberships).toEqual([
          { slug: tenant.slug, name: tenant.name, role: "owner" },
        ]);
        const outsider = await seed({ prefix: "detmemout", realm: "public" });
        expect((await directoryDetail(owner, outsider.id)).memberships).toEqual(
          [],
        );
      },
      60_000,
    );
  });

  describe("DELETE /:userId/sessions", () => {
    integrationTest(
      "ends every session of another account and counts them",
      async () => {
        const owner = await seedOwner("delall");
        const subject = await seed({
          prefix: "delallsub",
          realm: "public",
          sessions: 3,
        });
        const bystander = await seed({ prefix: "delallby", realm: "public" });
        for (const cookie of subject.cookies) {
          expect(await authenticates(cookie, "public")).toBe(true);
        }

        const response = await call(
          "DELETE",
          `/api/directory/${subject.id}/sessions`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(response))).toEqual({
          revoked: 3,
          grantsRevoked: 0,
          trustedDevicesForgotten: 0,
        });
        for (const cookie of subject.cookies) {
          expect(await authenticates(cookie, "public")).toBe(false);
        }
        expect(await authenticates(bystander.cookie, "public")).toBe(true);
        expect(await authenticates(owner.cookie, "cloud")).toBe(true);
        expect((await directoryDetail(owner, subject.id)).sessions).toEqual([]);
      },
      60_000,
    );

    integrationTest(
      "ends a cloud account's sessions so /api/me refuses them",
      async () => {
        const owner = await seedOwner("delcloud");
        const subject = await seedOwner("delcloudsub", 2);
        for (const cookie of subject.cookies) {
          expect(await authenticates(cookie, "cloud")).toBe(true);
        }
        const response = await call(
          "DELETE",
          `/api/directory/${subject.id}/sessions`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(response))).toEqual({
          revoked: 2,
          grantsRevoked: 0,
          trustedDevicesForgotten: 0,
        });
        for (const cookie of subject.cookies) {
          expect(await authenticates(cookie, "cloud")).toBe(false);
        }
      },
      60_000,
    );

    integrationTest(
      "spares the caller's current session when the caller targets themselves",
      async () => {
        const owner = await seedOwner("delself", 3);
        const response = await call(
          "DELETE",
          `/api/directory/${owner.id}/sessions`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(response))).toEqual({
          revoked: 2,
          grantsRevoked: 0,
          trustedDevicesForgotten: 0,
        });
        expect(await authenticates(nth(owner.cookies, 0), "cloud")).toBe(false);
        expect(await authenticates(nth(owner.cookies, 1), "cloud")).toBe(false);
        expect(await authenticates(owner.cookie, "cloud")).toBe(true);
        const detail = await directoryDetail(owner, owner.id);
        expect(detail.sessions.map((s) => [s.id, s.current])).toEqual([
          [nth(owner.sessionIds, 2), true],
        ]);
      },
      60_000,
    );

    integrationTest(
      "answers revoked 0 for an account with no sessions",
      async () => {
        const owner = await seedOwner("delnone");
        const subject = await seed({ prefix: "delnonesub", realm: "public" });
        const first = await call(
          "DELETE",
          `/api/directory/${subject.id}/sessions`,
          owner.cookie,
        );
        expect(directoryRevokedSchema.parse(await data(first))).toEqual({
          revoked: 1,
          grantsRevoked: 0,
          trustedDevicesForgotten: 0,
        });
        const again = await call(
          "DELETE",
          `/api/directory/${subject.id}/sessions`,
          owner.cookie,
        );
        expect(again.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(again))).toEqual({
          revoked: 0,
          grantsRevoked: 0,
          trustedDevicesForgotten: 0,
        });
      },
      60_000,
    );
  });

  describe("DELETE /:userId/sessions/:sessionId", () => {
    integrationTest(
      "ends exactly that session",
      async () => {
        const owner = await seedOwner("delone");
        const subject = await seed({
          prefix: "delonesub",
          realm: "public",
          sessions: 2,
        });
        const response = await call(
          "DELETE",
          `/api/directory/${subject.id}/sessions/${nth(subject.sessionIds, 0)}`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(response))).toEqual({
          revoked: 1,
        });
        expect(await authenticates(nth(subject.cookies, 0), "public")).toBe(
          false,
        );
        expect(await authenticates(nth(subject.cookies, 1), "public")).toBe(
          true,
        );
        expect(
          (await directoryDetail(owner, subject.id)).sessions.map((s) => s.id),
        ).toEqual([nth(subject.sessionIds, 1)]);
      },
      60_000,
    );

    integrationTest(
      "answers 404 for a session that belongs to another account",
      async () => {
        const owner = await seedOwner("deloneother");
        const subject = await seed({ prefix: "delonesubj", realm: "public" });
        const victim = await seed({ prefix: "delonevictim", realm: "public" });
        await expectError(
          await call(
            "DELETE",
            `/api/directory/${subject.id}/sessions/${nth(victim.sessionIds, 0)}`,
            owner.cookie,
          ),
          404,
        );
        expect(await authenticates(victim.cookie, "public")).toBe(true);
        expect(await authenticates(subject.cookie, "public")).toBe(true);
      },
      60_000,
    );

    integrationTest(
      "refuses to end the caller's own current session",
      async () => {
        const owner = await seedOwner("deloneself", 2);
        await expectError(
          await call(
            "DELETE",
            `/api/directory/${owner.id}/sessions/${nth(owner.sessionIds, 1)}`,
            owner.cookie,
          ),
          400,
        );
        expect(await authenticates(owner.cookie, "cloud")).toBe(true);
        // Another of the caller's own sessions may be ended.
        const other = await call(
          "DELETE",
          `/api/directory/${owner.id}/sessions/${nth(owner.sessionIds, 0)}`,
          owner.cookie,
        );
        expect(other.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(other))).toEqual({
          revoked: 1,
        });
        expect(await authenticates(nth(owner.cookies, 0), "cloud")).toBe(false);
        expect(await authenticates(owner.cookie, "cloud")).toBe(true);
      },
      60_000,
    );
  });

  describe("DELETE /:userId/grants/:clientId", () => {
    integrationTest(
      "revokes the account's live tokens for a tenant client and forgets its consent",
      async () => {
        const owner = await seedOwner("grrev");
        const tenant = await seedTenant(owner, "grantrevoke");
        const subject = await seed({ prefix: "grrevsub", realm: "public" });
        const bystander = await seed({ prefix: "grrevby", realm: "public" });
        const first = await tenantGrant(subject, tenant, {
          expectConsent: true,
        });
        const second = await tenantGrant(subject, tenant, {
          expectConsent: false,
        });
        const theirs = await tenantGrant(bystander, tenant, {
          expectConsent: true,
        });

        const response = await call(
          "DELETE",
          `/api/directory/${subject.id}/grants/${tenant.client.clientId}`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(response))).toEqual({
          revoked: 2,
        });

        for (const grant of [first, second]) {
          expect(
            (await tenantRefresh(tenant, grant.refreshToken ?? "")).ok,
          ).toBe(false);
        }
        expect(
          (await tenantRefresh(tenant, theirs.refreshToken ?? "")).status,
        ).toBe(200);

        const detail = await directoryDetail(owner, subject.id);
        const entry = detail.grants.find(
          (grant) => grant.clientId === tenant.client.clientId,
        );
        if (entry) {
          expect(entry.activeTokens).toBe(0);
          expect(entry.consented).toBe(false);
        }
        // The consent is gone: the next sign-in asks again.
        await tenantGrant(subject, tenant, { expectConsent: true });
      },
      90_000,
    );

    integrationTest(
      "answers revoked 0 for a consent-only grant and removes the consent",
      async () => {
        const owner = await seedOwner("grcons");
        const tenant = await seedTenant(owner, "grantconsent");
        const subject = await seed({ prefix: "grconssub", realm: "public" });
        await tenantGrant(subject, tenant, {
          expectConsent: true,
          offline: false,
          exchange: false,
        });
        const response = await call(
          "DELETE",
          `/api/directory/${subject.id}/grants/${tenant.client.clientId}`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(response))).toEqual({
          revoked: 0,
        });
        const detail = await directoryDetail(owner, subject.id);
        expect(
          detail.grants.filter(
            (grant) =>
              grant.clientId === tenant.client.clientId &&
              (grant.consented || grant.activeTokens > 0),
          ),
        ).toEqual([]);
      },
      60_000,
    );

    integrationTest(
      "revokes a first-party grant so its refresh token stops working",
      async () => {
        const owner = await seedOwner("grweb");
        const grantee = await seedOwner("grwebsub");
        const web = await createClient(owner, {
          kind: "web",
          name: "Revoked web",
          redirectUris: [WEB_CALLBACK],
          resources: [WEB],
        });
        const refreshToken = await firstPartyGrant(grantee, web);
        const response = await call(
          "DELETE",
          `/api/directory/${grantee.id}/grants/${web.clientId}`,
          owner.cookie,
        );
        expect(response.status).toBe(200);
        expect(directoryRevokedSchema.parse(await data(response))).toEqual({
          revoked: 1,
        });
        expect((await firstPartyRefresh(web, refreshToken)).ok).toBe(false);
        const entry = (await directoryDetail(owner, grantee.id)).grants.find(
          (grant) => grant.clientId === web.clientId,
        );
        if (entry) {
          expect(entry.activeTokens).toBe(0);
          expect(entry.consented).toBe(false);
        }
      },
      60_000,
    );
  });
});

type Credentials = { clientId: string; clientSecret: string | null };

const tenantClientPath = (slug: string, clientId: string) =>
  `/api/tenants/${slug}/clients/${encodeURIComponent(clientId)}`;

function expectTenantRefusal(response: Response) {
  expect([401, 403, 404]).toContain(response.status);
}

async function createTenantClient(
  cookie: string,
  slug: string,
  body:
    | {
        kind: "web" | "native";
        name: string;
        redirectUris: string[];
        resources: string[];
      }
    | { kind: "service"; name: string; resources: string[] },
): Promise<Credentials> {
  const created = await call(
    "POST",
    `/api/tenants/${slug}/clients`,
    cookie,
    body,
  );
  expect(created.status).toBe(201);
  return oauthClientCredentialsSchema.parse(await data(created));
}

async function addTenantResource(
  cookie: string,
  slug: string,
  identifier: string,
) {
  const created = await call("POST", `/api/tenants/${slug}/resources`, cookie, {
    identifier,
    name: `API ${identifier}`,
  });
  expect(created.status).toBe(201);
}

async function tenantDetail(cookie: string, slug: string) {
  const response = await call("GET", `/api/tenants/${slug}`, cookie);
  expect(response.status).toBe(200);
  return tenantDetailSchema.parse(await data(response));
}

async function tenantClientSummary(
  cookie: string,
  slug: string,
  clientId: string,
) {
  return (await tenantDetail(cookie, slug)).clients.find(
    (client) => client.clientId === clientId,
  );
}

async function addTenantAdmin(owner: Account, tenant: Tenant, prefix: string) {
  const admin = await seed({ prefix, realm: "public", twoFactor: true });
  expect(
    (
      await call("POST", `/api/tenants/${tenant.slug}/members`, owner.cookie, {
        account: admin.username,
        role: "admin",
      })
    ).status,
  ).toBe(201);
  return admin;
}

function tenantMachineToken(
  tenant: Tenant,
  client: Credentials,
  resource = tenant.resource,
) {
  return tokenRequest(
    { grant_type: "client_credentials", resource, scope: "service" },
    basic(client.clientId, client.clientSecret),
  );
}

/** Runs authorize (and consent if asked) for a tenant client; returns the code. */
async function tenantCode(account: Account, tenant: Tenant, clientId: string) {
  const flow = await pkce();
  const authorize = await request(
    `/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: tenant.callback,
      scope: "openid offline_access",
      resource: tenant.resource,
      state: "code-state",
      code_challenge: flow.challenge,
      code_challenge_method: "S256",
    })}`,
    { headers: { Cookie: account.cookie } },
  );
  expect(authorize.status).toBe(302);
  let callback = new URL(authorize.headers.get("Location") ?? "");
  if (callback.pathname === "/consent") {
    const consent = await call(
      "POST",
      "/api/auth/oauth2/consent",
      account.cookie,
      {
        accept: true,
        oauth_query: callback.search.slice(1),
      },
    );
    expect(consent.status).toBe(200);
    callback = new URL(redirectSchema.parse(await consent.json()).url);
  }
  expect(`${callback.origin}${callback.pathname}`).toBe(tenant.callback);
  return {
    code: callback.searchParams.get("code") ?? "",
    verifier: flow.verifier,
  };
}

function exchangeTenantCode(
  tenant: Tenant,
  client: Credentials,
  grant: { code: string; verifier: string },
) {
  return tokenRequest(
    {
      grant_type: "authorization_code",
      code: grant.code,
      code_verifier: grant.verifier,
      redirect_uri: tenant.callback,
      resource: tenant.resource,
    },
    basic(client.clientId, client.clientSecret),
  );
}

describe("PATCH /api/tenants/:slug/clients/:clientId", () => {
  integrationTest(
    "is open to the owner and the tenant's owners and admins",
    async () => {
      const owner = await seedOwner("tpacc");
      const tenant = await seedTenant(owner, "tpatchaccess");
      const admin = await addTenantAdmin(owner, tenant, "tpaccadmin");
      const target = tenantClientPath(tenant.slug, tenant.client.clientId);
      for (const [caller, name] of [
        [owner, "Renamed by owner"],
        [tenant.developer, "Renamed by tenant owner"],
        [admin, "Renamed by admin"],
      ] as const) {
        const response = await call("PATCH", target, caller.cookie, { name });
        expect(response.status).toBe(200);
        expect(oauthClientSummarySchema.parse(await data(response)).name).toBe(
          name,
        );
        expect(
          (
            await tenantClientSummary(
              owner.cookie,
              tenant.slug,
              tenant.client.clientId,
            )
          )?.name,
        ).toBe(name);
      }
    },
    60_000,
  );

  integrationTest(
    "refuses another tenant's member, a non-member and an anonymous caller",
    async () => {
      const owner = await seedOwner("tpref");
      const tenant = await seedTenant(owner, "tpatchrefused");
      const elsewhere = await seedTenant(owner, "tpatchelsewhere");
      const stranger = await seed({
        prefix: "tprefstranger",
        realm: "public",
        twoFactor: true,
      });
      const target = tenantClientPath(tenant.slug, tenant.client.clientId);
      expectTenantRefusal(
        await call("PATCH", target, elsewhere.developer.cookie, {
          name: "Nope",
        }),
      );
      expectTenantRefusal(
        await call("PATCH", target, stranger.cookie, { name: "Nope" }),
      );
      expectTenantRefusal(
        await call("PATCH", target, undefined, { name: "Nope" }),
      );
      expect(
        (
          await tenantClientSummary(
            owner.cookie,
            tenant.slug,
            tenant.client.clientId,
          )
        )?.name,
      ).toBe(tenant.clientName);
    },
    60_000,
  );

  integrationTest(
    "refuses an empty body and invalid fields with 400",
    async () => {
      const owner = await seedOwner("tpinv");
      const tenant = await seedTenant(owner, "tpatchinvalid");
      const before = await tenantClientSummary(
        owner.cookie,
        tenant.slug,
        tenant.client.clientId,
      );
      for (const body of [
        {},
        { name: "" },
        { name: "x".repeat(101) },
        { redirectUris: [] },
        { redirectUris: ["not a url"] },
        { resources: [] },
        { disabled: "yes" },
      ]) {
        await expectError(
          await call(
            "PATCH",
            tenantClientPath(tenant.slug, tenant.client.clientId),
            tenant.developer.cookie,
            body,
          ),
          400,
        );
      }
      expect(
        await tenantClientSummary(
          owner.cookie,
          tenant.slug,
          tenant.client.clientId,
        ),
      ).toEqual(before);
    },
    60_000,
  );

  integrationTest(
    "answers 404 for a client that is not the tenant's",
    async () => {
      const owner = await seedOwner("tp404");
      const tenant = await seedTenant(owner, "tpatchmissing");
      const other = await seedTenant(owner, "tpatchother");
      const firstParty = await createClient(owner, {
        kind: "web",
        name: "First party",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      for (const caller of [owner, tenant.developer]) {
        for (const clientId of [
          "no-such-client",
          other.client.clientId,
          firstParty.clientId,
        ]) {
          await expectError(
            await call(
              "PATCH",
              tenantClientPath(tenant.slug, clientId),
              caller.cookie,
              {
                name: "Hijacked",
              },
            ),
            404,
          );
        }
      }
      expect(await publicClientName(other.client.clientId)).toBe(
        other.clientName,
      );
      expect((await listedClient(owner, firstParty.clientId))?.name).toBe(
        "First party",
      );
    },
    60_000,
  );

  integrationTest(
    "returns the updated summary exactly as the detail lists it",
    async () => {
      const owner = await seedOwner("tpname");
      const tenant = await seedTenant(owner, "tpatchname");
      const before = await tenantClientSummary(
        owner.cookie,
        tenant.slug,
        tenant.client.clientId,
      );
      if (!before) throw new Error("tenant client is not in the detail");
      const response = await call(
        "PATCH",
        tenantClientPath(tenant.slug, tenant.client.clientId),
        tenant.developer.cookie,
        { name: "Fresh name" },
      );
      expect(response.status).toBe(200);
      const summary = oauthClientSummarySchema.parse(await data(response));
      expect(summary).toEqual({ ...before, name: "Fresh name" });
      expect(
        await tenantClientSummary(
          owner.cookie,
          tenant.slug,
          tenant.client.clientId,
        ),
      ).toEqual(summary);
    },
    60_000,
  );

  integrationTest(
    "replaces a web client's redirects with https URIs",
    async () => {
      const owner = await seedOwner("tpredw");
      const tenant = await seedTenant(owner, "tpatchredirweb");
      const replacement = [
        `https://app.${tenant.slug}.example/auth/v2`,
        `https://other.${tenant.slug}.example/callback`,
      ];
      const response = await call(
        "PATCH",
        tenantClientPath(tenant.slug, tenant.client.clientId),
        tenant.developer.cookie,
        { redirectUris: replacement },
      );
      expect(response.status).toBe(200);
      expect(
        [
          ...oauthClientSummarySchema.parse(await data(response)).redirectUris,
        ].sort(),
      ).toEqual([...replacement].sort());
      expect(
        [
          ...((
            await tenantClientSummary(
              owner.cookie,
              tenant.slug,
              tenant.client.clientId,
            )
          )?.redirectUris ?? []),
        ].sort(),
      ).toEqual([...replacement].sort());
    },
    60_000,
  );

  integrationTest(
    "replaces a native client's redirects with loopback http or a private-use scheme",
    async () => {
      const owner = await seedOwner("tpredn");
      const tenant = await seedTenant(owner, "tpatchredirnative");
      const native = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "native",
          name: "Native app",
          redirectUris: ["http://127.0.0.1/callback"],
          resources: [tenant.resource],
        },
      );
      const replacement = [
        "http://localhost/callback",
        "com.example.app:/callback",
      ];
      const response = await call(
        "PATCH",
        tenantClientPath(tenant.slug, native.clientId),
        tenant.developer.cookie,
        { redirectUris: replacement },
      );
      expect(response.status).toBe(200);
      expect(
        [
          ...((
            await tenantClientSummary(
              owner.cookie,
              tenant.slug,
              native.clientId,
            )
          )?.redirectUris ?? []),
        ].sort(),
      ).toEqual([...replacement].sort());
    },
    60_000,
  );

  integrationTest(
    "refuses redirects on a service client",
    async () => {
      const owner = await seedOwner("tpreds");
      const tenant = await seedTenant(owner, "tpatchredirservice");
      const service = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "service",
          name: "Worker",
          resources: [tenant.resource],
        },
      );
      await expectError(
        await call(
          "PATCH",
          tenantClientPath(tenant.slug, service.clientId),
          tenant.developer.cookie,
          { redirectUris: [tenant.callback] },
        ),
        400,
      );
    },
    60_000,
  );

  integrationTest(
    "refuses a redirect that breaks the rules and names it",
    async () => {
      const owner = await seedOwner("tpredbad");
      const tenant = await seedTenant(owner, "tpatchredirbad");
      const native = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "native",
          name: "Native app",
          redirectUris: ["http://127.0.0.1/callback"],
          resources: [tenant.resource],
        },
      );
      const cases: Array<[string, string]> = [
        [tenant.client.clientId, `http://app.${tenant.slug}.example/callback`],
        // A web client never takes plain http, loopback included, nor https on loopback.
        [tenant.client.clientId, "http://localhost:3000/callback"],
        [tenant.client.clientId, "http://127.0.0.1:8080/callback"],
        [tenant.client.clientId, "http://[::1]:8080/callback"],
        [tenant.client.clientId, "https://localhost/callback"],
        [tenant.client.clientId, "https://127.0.0.1/callback"],
        [tenant.client.clientId, "https://[::1]/callback"],
        [
          tenant.client.clientId,
          `https://app.${tenant.slug}.example/callback#frag`,
        ],
        [
          tenant.client.clientId,
          `https://user:secret@app.${tenant.slug}.example/callback`,
        ],
        [native.clientId, "http://native.example.com/callback"],
        [native.clientId, "http://127.0.0.1/callback#frag"],
        [native.clientId, "http://user:secret@127.0.0.1/callback"],
      ];
      for (const [clientId, uri] of cases) {
        const before = await tenantClientSummary(
          owner.cookie,
          tenant.slug,
          clientId,
        );
        const response = await call(
          "PATCH",
          tenantClientPath(tenant.slug, clientId),
          tenant.developer.cookie,
          { redirectUris: [tenant.callback, uri] },
        );
        expect({ uri, status: response.status }).toEqual({ uri, status: 400 });
        expect(
          errorSchema.parse(await response.json()).error.message,
        ).toContain(uri);
        expect(
          await tenantClientSummary(owner.cookie, tenant.slug, clientId),
        ).toEqual(before);
      }
    },
    60_000,
  );

  integrationTest(
    "replaces resources with the tenant's own APIs, and client_credentials follows",
    async () => {
      const owner = await seedOwner("tpres");
      const tenant = await seedTenant(owner, "tpatchresources");
      const second = `https://second.${tenant.slug}.example`;
      await addTenantResource(tenant.developer.cookie, tenant.slug, second);
      const service = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "service",
          name: "Worker",
          resources: [tenant.resource],
        },
      );
      expect((await tenantMachineToken(tenant, service)).status).toBe(200);
      expect((await tenantMachineToken(tenant, service, second)).ok).toBe(
        false,
      );

      const response = await call(
        "PATCH",
        tenantClientPath(tenant.slug, service.clientId),
        tenant.developer.cookie,
        { resources: [second] },
      );
      expect(response.status).toBe(200);
      expect(
        oauthClientSummarySchema.parse(await data(response)).resources,
      ).toEqual([second]);
      expect(
        (await tenantClientSummary(owner.cookie, tenant.slug, service.clientId))
          ?.resources,
      ).toEqual([second]);
      expect((await tenantMachineToken(tenant, service, second)).status).toBe(
        200,
      );
      expect((await tenantMachineToken(tenant, service)).ok).toBe(false);
    },
    60_000,
  );

  integrationTest(
    "refuses a first-party or another tenant's resource and names it",
    async () => {
      const owner = await seedOwner("tpresbad");
      const tenant = await seedTenant(owner, "tpatchresbad");
      const other = await seedTenant(owner, "tpatchresother");
      for (const foreign of [
        WEB,
        other.resource,
        "https://unknown.example/api",
      ]) {
        const error = await expectError(
          await call(
            "PATCH",
            tenantClientPath(tenant.slug, tenant.client.clientId),
            tenant.developer.cookie,
            { resources: [tenant.resource, foreign] },
          ),
          400,
        );
        expect(error.message).toContain(foreign);
      }
      expect(
        (
          await tenantClientSummary(
            owner.cookie,
            tenant.slug,
            tenant.client.clientId,
          )
        )?.resources,
      ).toEqual([tenant.resource]);
    },
    60_000,
  );

  integrationTest(
    "disabling revokes the client's refresh tokens; re-enabling clears the flag",
    async () => {
      const owner = await seedOwner("tpdis");
      const tenant = await seedTenant(owner, "tpatchdisable");
      const user = await seed({ prefix: "tpdisuser", realm: "public" });
      const grant = await tenantGrant(user, tenant, { expectConsent: true });
      const refreshToken = grant.refreshToken;
      if (refreshToken === undefined)
        throw new Error("no refresh token issued");
      expect(
        (
          await tenantClientSummary(
            owner.cookie,
            tenant.slug,
            tenant.client.clientId,
          )
        )?.activeGrants,
      ).toBe(1);

      const disabled = await call(
        "PATCH",
        tenantClientPath(tenant.slug, tenant.client.clientId),
        tenant.developer.cookie,
        { disabled: true },
      );
      expect(disabled.status).toBe(200);
      const summary = oauthClientSummarySchema.parse(await data(disabled));
      expect(summary.disabled).toBe(true);
      expect(summary.activeGrants).toBe(0);

      const enabled = await call(
        "PATCH",
        tenantClientPath(tenant.slug, tenant.client.clientId),
        tenant.developer.cookie,
        { disabled: false },
      );
      expect(enabled.status).toBe(200);
      expect(oauthClientSummarySchema.parse(await data(enabled)).disabled).toBe(
        false,
      );
      expect(
        (
          await tenantClientSummary(
            owner.cookie,
            tenant.slug,
            tenant.client.clientId,
          )
        )?.disabled,
      ).toBe(false);
      expect((await tenantRefresh(tenant, refreshToken)).ok).toBe(false);
    },
    60_000,
  );
});

describe("PATCH /api/oauth/clients/:clientId redirect rules", () => {
  integrationTest(
    "refuses a non-loopback http redirect on a web client and names it",
    async () => {
      const owner = await seedOwner("fpredhttp");
      const client = await createClient(owner, {
        kind: "web",
        name: "Plain http",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const uri = "http://denizlg24.com/auth/callback";
      const error = await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          redirectUris: [uri],
        }),
        400,
      );
      expect(error.message).toContain(uri);
      expect(
        (await listedClient(owner, client.clientId))?.redirectUris,
      ).toEqual([WEB_CALLBACK]);
    },
    60_000,
  );

  integrationTest(
    "refuses loopback redirects, http or https, on a web client and names them",
    async () => {
      const owner = await seedOwner("fpredloop");
      const client = await createClient(owner, {
        kind: "web",
        name: "Loopback web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      for (const uri of [
        "http://localhost:3000/auth/callback",
        "http://127.0.0.1:3000/auth/callback",
        "http://[::1]:3000/auth/callback",
        "https://localhost/auth/callback",
        "https://127.0.0.1/auth/callback",
      ]) {
        const response = await call(
          "PATCH",
          path(client.clientId),
          owner.cookie,
          {
            redirectUris: [WEB_CALLBACK, uri],
          },
        );
        expect({ uri, status: response.status }).toEqual({ uri, status: 400 });
        expect(
          errorSchema.parse(await response.json()).error.message,
        ).toContain(uri);
      }
      expect(
        (await listedClient(owner, client.clientId))?.redirectUris,
      ).toEqual([WEB_CALLBACK]);
    },
    60_000,
  );

  integrationTest(
    "refuses userinfo in a redirect and names it",
    async () => {
      const owner = await seedOwner("fpreduser");
      const client = await createClient(owner, {
        kind: "web",
        name: "Userinfo",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const uri = "https://user:secret@denizlg24.com/auth/callback";
      const error = await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          redirectUris: [uri],
        }),
        400,
      );
      expect(error.message).toContain(uri);
    },
    60_000,
  );

  integrationTest(
    "refuses non-loopback http on a native client and names it",
    async () => {
      const owner = await seedOwner("fprednathttp");
      const client = await createClient(owner, {
        kind: "native",
        name: "Native http",
        redirectUris: ["http://127.0.0.1/callback"],
        resources: [WEB],
      });
      const uri = "http://desktop.example.com/callback";
      const error = await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          redirectUris: [uri],
        }),
        400,
      );
      expect(error.message).toContain(uri);
      expect(
        (await listedClient(owner, client.clientId))?.redirectUris,
      ).toEqual(["http://127.0.0.1/callback"]);
    },
    60_000,
  );

  integrationTest(
    "accepts loopback http on a native client",
    async () => {
      const owner = await seedOwner("fprednatloop");
      const client = await createClient(owner, {
        kind: "native",
        name: "Native loopback",
        redirectUris: ["http://127.0.0.1/callback"],
        resources: [WEB],
      });
      const replacement = [
        "http://localhost/callback",
        "http://127.0.0.1:4000/callback",
        "http://[::1]/callback",
      ];
      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          redirectUris: replacement,
        },
      );
      expect(response.status).toBe(200);
      expect(
        [
          ...((await listedClient(owner, client.clientId))?.redirectUris ?? []),
        ].sort(),
      ).toEqual([...replacement].sort());
    },
    60_000,
  );

  integrationTest(
    "holds a web client created with only loopback http redirects to native redirect rules, secret intact",
    async () => {
      const owner = await seedOwner("fpredwebnat");
      const client = await createClient(owner, {
        kind: "web",
        name: "Loopback-only web",
        redirectUris: ["http://127.0.0.1/callback"],
        resources: [WEB],
      });
      expect(client.clientSecret).toBeString();

      const replacement = "http://localhost:5000/callback";
      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        { redirectUris: [replacement] },
      );
      expect(response.status).toBe(200);
      expect(
        (await listedClient(owner, client.clientId))?.redirectUris,
      ).toEqual([replacement]);

      const plainHttp = "http://loopback-web.example.com/callback";
      const error = await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          redirectUris: [plainHttp],
        }),
        400,
      );
      expect(error.message).toContain(plainHttp);
      expect(
        (await listedClient(owner, client.clientId))?.redirectUris,
      ).toEqual([replacement]);

      // Still confidential: the secret exchanges a code on the new redirect.
      const refreshToken = await firstPartyGrant(owner, client, replacement);
      expect(refreshToken.length).toBeGreaterThan(0);
    },
    60_000,
  );

  integrationTest(
    "refuses a redirect with a fragment and names it",
    async () => {
      const owner = await seedOwner("fpredfrag");
      const client = await createClient(owner, {
        kind: "web",
        name: "Fragment",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const uri = `${WEB}/auth/callback#frag`;
      const error = await expectError(
        await call("PATCH", path(client.clientId), owner.cookie, {
          redirectUris: [uri],
        }),
        400,
      );
      expect(error.message).toContain(uri);
    },
    60_000,
  );

  integrationTest(
    "accepts a private-use scheme on a native client",
    async () => {
      const owner = await seedOwner("fpredscheme");
      const client = await createClient(owner, {
        kind: "native",
        name: "Scheme native",
        redirectUris: ["http://127.0.0.1/callback"],
        resources: [WEB],
      });
      const response = await call(
        "PATCH",
        path(client.clientId),
        owner.cookie,
        {
          redirectUris: ["com.example.app:/callback"],
        },
      );
      expect(response.status).toBe(200);
      expect(
        (await listedClient(owner, client.clientId))?.redirectUris,
      ).toEqual(["com.example.app:/callback"]);
    },
    60_000,
  );
});

describe("POST /api/tenants/:slug/clients/:clientId/rotate-secret", () => {
  const rotatePath = (slug: string, clientId: string) =>
    `${tenantClientPath(slug, clientId)}/rotate-secret`;

  integrationTest(
    "issues a new secret to a service client and retires the old one",
    async () => {
      const owner = await seedOwner("rotsvc");
      const tenant = await seedTenant(owner, "rotateservice");
      const service = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "service",
          name: "Worker",
          resources: [tenant.resource],
        },
      );
      expect((await tenantMachineToken(tenant, service)).status).toBe(200);

      const response = await call(
        "POST",
        rotatePath(tenant.slug, service.clientId),
        tenant.developer.cookie,
      );
      expect(response.status).toBe(200);
      const rotated = oauthClientCredentialsSchema.parse(await data(response));
      expect(rotated.clientId).toBe(service.clientId);
      expect(rotated.clientSecret).toBeString();
      expect(rotated.clientSecret?.length ?? 0).toBeGreaterThan(0);
      expect(rotated.clientSecret).not.toBe(service.clientSecret);

      expect((await tenantMachineToken(tenant, service)).ok).toBe(false);
      expect((await tenantMachineToken(tenant, rotated)).status).toBe(200);
    },
    60_000,
  );

  integrationTest(
    "issues a new secret to a web client; only the new one exchanges a code",
    async () => {
      const owner = await seedOwner("rotweb");
      const tenant = await seedTenant(owner, "rotateweb");
      const user = await seed({ prefix: "rotwebuser", realm: "public" });
      const response = await call(
        "POST",
        rotatePath(tenant.slug, tenant.client.clientId),
        owner.cookie,
      );
      expect(response.status).toBe(200);
      const rotated = oauthClientCredentialsSchema.parse(await data(response));
      expect(rotated.clientId).toBe(tenant.client.clientId);
      expect(rotated.clientSecret?.length ?? 0).toBeGreaterThan(0);
      expect(rotated.clientSecret).not.toBe(tenant.client.clientSecret);

      const stale = await exchangeTenantCode(
        tenant,
        tenant.client,
        await tenantCode(user, tenant, tenant.client.clientId),
      );
      expect(stale.ok).toBe(false);
      const fresh = await exchangeTenantCode(
        tenant,
        rotated,
        await tenantCode(user, tenant, tenant.client.clientId),
      );
      expect(fresh.status).toBe(200);
    },
    60_000,
  );

  integrationTest(
    "lets a tenant admin who did not create the client rotate it",
    async () => {
      const owner = await seedOwner("rotadmin");
      const tenant = await seedTenant(owner, "rotateadmin");
      const admin = await addTenantAdmin(owner, tenant, "rotadminmember");
      const service = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "service",
          name: "Worker",
          resources: [tenant.resource],
        },
      );
      const response = await call(
        "POST",
        rotatePath(tenant.slug, service.clientId),
        admin.cookie,
      );
      expect(response.status).toBe(200);
      const rotated = oauthClientCredentialsSchema.parse(await data(response));
      expect((await tenantMachineToken(tenant, rotated)).status).toBe(200);
    },
    60_000,
  );

  integrationTest(
    "refuses a native client with 400",
    async () => {
      const owner = await seedOwner("rotnative");
      const tenant = await seedTenant(owner, "rotatenative");
      const native = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "native",
          name: "Native app",
          redirectUris: ["http://127.0.0.1/callback"],
          resources: [tenant.resource],
        },
      );
      await expectError(
        await call(
          "POST",
          rotatePath(tenant.slug, native.clientId),
          tenant.developer.cookie,
        ),
        400,
      );
    },
    60_000,
  );

  integrationTest(
    "answers 404 for a client that is not the tenant's and leaves its secret alone",
    async () => {
      const owner = await seedOwner("rot404");
      const tenant = await seedTenant(owner, "rotatemissing");
      const other = await seedTenant(owner, "rotateother");
      const otherService = await createTenantClient(
        other.developer.cookie,
        other.slug,
        {
          kind: "service",
          name: "Other worker",
          resources: [other.resource],
        },
      );
      const firstParty = await createClient(owner, {
        kind: "service",
        name: "First-party worker",
        resources: [API],
      });
      for (const clientId of [
        "no-such-client",
        otherService.clientId,
        firstParty.clientId,
      ]) {
        await expectError(
          await call("POST", rotatePath(tenant.slug, clientId), owner.cookie),
          404,
        );
      }
      expect((await tenantMachineToken(other, otherService)).status).toBe(200);
      expect(
        (
          await tokenRequest(
            {
              grant_type: "client_credentials",
              resource: API,
              scope: "superuser",
            },
            basic(firstParty.clientId, firstParty.clientSecret),
          )
        ).status,
      ).toBe(200);
    },
    60_000,
  );

  integrationTest(
    "refuses another tenant's member, a non-member and an anonymous caller",
    async () => {
      const owner = await seedOwner("rotref");
      const tenant = await seedTenant(owner, "rotaterefused");
      const elsewhere = await seedTenant(owner, "rotateelsewhere");
      const stranger = await seed({
        prefix: "rotrefstranger",
        realm: "public",
        twoFactor: true,
      });
      const service = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "service",
          name: "Worker",
          resources: [tenant.resource],
        },
      );
      const target = rotatePath(tenant.slug, service.clientId);
      expectTenantRefusal(
        await call("POST", target, elsewhere.developer.cookie),
      );
      expectTenantRefusal(await call("POST", target, stranger.cookie));
      expectTenantRefusal(await call("POST", target));
      expect((await tenantMachineToken(tenant, service)).status).toBe(200);
    },
    60_000,
  );
});

describe("DELETE /api/audiences/:id", () => {
  const audienceList = async (owner: Account) => {
    const response = await call("GET", "/api/audiences", owner.cookie);
    expect(response.status).toBe(200);
    return z.array(audienceSchema).parse(await data(response));
  };
  const createAudience = async (owner: Account, name: string) => {
    const response = await call("POST", "/api/audiences", owner.cookie, {
      name,
      access: "emails",
      emails: [],
      mfa: "optional",
    });
    expect(response.status).toBe(201);
    return audienceSchema.parse(await data(response));
  };
  const assign = async (owner: Account, slug: string, audienceId: string) => {
    expect(
      (
        await call("PUT", `/api/audiences/apps/${slug}`, owner.cookie, {
          audienceId,
        })
      ).status,
    ).toBe(200);
  };

  integrationTest(
    "is refused to anyone but the owner",
    async () => {
      const owner = await seedOwner("auddelauth");
      const member = await seed({ prefix: "auddelmember", realm: "cloud" });
      const outsider = await seed({
        prefix: "auddelpublic",
        realm: "public",
        twoFactor: true,
      });
      const audience = await createAudience(owner, "Guarded audience");
      for (const cookie of [member.cookie, outsider.cookie, undefined]) {
        expectRefused(
          await call("DELETE", `/api/audiences/${audience.id}`, cookie),
        );
      }
      expect((await audienceList(owner)).map((entry) => entry.id)).toContain(
        audience.id,
      );
    },
    60_000,
  );

  integrationTest(
    "answers 404 for an unknown audience",
    async () => {
      const owner = await seedOwner("auddel404");
      await expectError(
        await call(
          "DELETE",
          `/api/audiences/${crypto.randomUUID()}`,
          owner.cookie,
        ),
        404,
      );
    },
    60_000,
  );

  integrationTest(
    "refuses with 409 naming the apps while the audience is assigned",
    async () => {
      const owner = await seedOwner("auddel409");
      const first = await seedTenant(owner, "audassignedone");
      const second = await seedTenant(owner, "audassignedtwo");
      const audience = await createAudience(owner, "Assigned audience");
      await assign(owner, first.slug, audience.id);
      await assign(owner, second.slug, audience.id);
      const error = await expectError(
        await call("DELETE", `/api/audiences/${audience.id}`, owner.cookie),
        409,
      );
      expect(error.message).toContain(first.name);
      expect(error.message).toContain(second.name);
      expect((await audienceList(owner)).map((entry) => entry.id)).toContain(
        audience.id,
      );
    },
    60_000,
  );

  integrationTest(
    "deletes an unassigned audience and its pending invitations",
    async () => {
      const owner = await seedOwner("auddel");
      const tenant = await seedTenant(owner, "auddeleted");
      const doomed = await createAudience(owner, "Doomed audience");
      const successor = await createAudience(owner, "Successor audience");
      await assign(owner, tenant.slug, doomed.id);
      const invited = await call(
        "POST",
        `/api/audiences/apps/${tenant.slug}/invitations`,
        owner.cookie,
        {
          email: "invitee-auddel@example.com",
          clientId: tenant.client.clientId,
          destination: `https://app.${tenant.slug}.example/auth/login`,
        },
      );
      expect(invited.status).toBe(201);
      const invitation = inviteAudienceResultSchema.parse(await data(invited));
      if (invitation.status !== "invited")
        throw new Error("no invitation token");
      const preview = () =>
        call("POST", "/api/public/invitations/preview", undefined, {
          token: invitation.token,
        });

      expect((await preview()).status).toBe(200);
      const pendingFor = async (audienceId: string) =>
        (
          await h().db.query.authAudienceInvite.findMany({
            columns: { id: true },
            where: eq(authAudienceInvite.audienceId, audienceId),
          })
        ).length;

      // Moving the app to another audience leaves the doomed one unassigned.
      // Reassignment already drops the invitations issued through the app, so
      // a pending row is planted for the unassigned audience to own.
      await assign(owner, tenant.slug, successor.id);
      await h()
        .db.insert(authAudienceInvite)
        .values({
          id: crypto.randomUUID(),
          tenantId: tenant.id,
          tokenHash: `fixture-${crypto.randomUUID()}`,
          audienceId: doomed.id,
          email: "planted-auddel@example.com",
          clientId: tenant.client.clientId,
          destination: `https://app.${tenant.slug}.example/auth/login`,
          expiresAt: new Date(Date.now() + 86_400_000),
        });
      expect(await pendingFor(doomed.id)).toBeGreaterThan(0);

      const response = await call(
        "DELETE",
        `/api/audiences/${doomed.id}`,
        owner.cookie,
      );
      expect(response.status).toBe(200);
      expect(
        z
          .object({ id: z.string(), deleted: z.literal(true) })
          .parse(await data(response)),
      ).toEqual({ id: doomed.id, deleted: true });
      const remaining = (await audienceList(owner)).map((entry) => entry.id);
      expect(remaining).not.toContain(doomed.id);
      expect(remaining).toContain(successor.id);

      expect(await pendingFor(doomed.id)).toBe(0);
      const after = await preview();
      expect(after.status).toBeGreaterThanOrEqual(400);
      expect(after.status).toBeLessThan(500);
    },
    60_000,
  );
});

describe("POST /api/tenants slug reservation", () => {
  integrationTest(
    "refuses the reserved slug `new`, however it is cased",
    async () => {
      const owner = await seedOwner("slugnew");
      for (const slug of ["new", "NEW"]) {
        await expectError(
          await call("POST", "/api/tenants", owner.cookie, {
            slug,
            name: "Reserved",
          }),
          400,
        );
      }
      expect((await call("GET", "/api/tenants/new", owner.cookie)).status).toBe(
        404,
      );
    },
    60_000,
  );

  integrationTest(
    "still accepts slugs that merely contain `new`",
    async () => {
      const owner = await seedOwner("slugnews");
      for (const slug of ["news", "new-app", "renew"]) {
        const response = await call("POST", "/api/tenants", owner.cookie, {
          slug,
          name: `Tenant ${slug}`,
        });
        expect({ slug, status: response.status }).toEqual({
          slug,
          status: 201,
        });
      }
    },
    60_000,
  );
});

async function liveRefreshTokens(userId: string) {
  const now = Date.now();
  const rows = await h().db.query.authOauthRefreshToken.findMany({
    columns: { revoked: true, expiresAt: true },
    where: eq(authOauthRefreshToken.userId, userId),
  });
  return rows.filter(
    (row) =>
      row.revoked === null &&
      (row.expiresAt === null || row.expiresAt.getTime() > now),
  ).length;
}

async function plantTrustedDevices(userId: string, count: number) {
  for (let i = 0; i < count; i++) {
    await h()
      .db.insert(authVerification)
      .values({
        id: crypto.randomUUID(),
        identifier: `trust-device-${crypto.randomUUID()}`,
        value: userId,
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      });
  }
}

async function trustedDeviceRows(userId: string) {
  return (
    await h().db.query.authVerification.findMany({
      columns: { id: true },
      where: and(
        eq(authVerification.value, userId),
        like(authVerification.identifier, "trust-device-%"),
      ),
    })
  ).length;
}

async function trustedDeviceCount(cookie: string) {
  const response = await call("GET", "/api/auth/trusted-devices", cookie);
  expect(response.status).toBe(200);
  const body = z
    .union([
      z.object({ data: trustedDevicesSummarySchema }),
      trustedDevicesSummarySchema,
    ])
    .parse(await response.json());
  return "data" in body ? body.data.count : body.count;
}

describe("DELETE /api/directory/:userId/sessions signs out everywhere", () => {
  integrationTest(
    "revokes every refresh token and forgets trusted devices of another account",
    async () => {
      const owner = await seedOwner("soeowner");
      const victim = await seedOwner("soevictim", 2);
      const bystander = await seedOwner("soeby");
      const tenant = await seedTenant(owner, "signouteverywhere");
      const web = await createClient(owner, {
        kind: "web",
        name: "Everywhere web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });

      const remembered = await firstPartyGrant(victim, web);
      expect(remembered.startsWith("rm_")).toBe(true);
      expect((await firstPartyRefresh(web, remembered)).status).toBe(200);
      const tenantGranted = await tenantGrant(victim, tenant, {
        expectConsent: true,
      });
      const tenantRefreshed = await tenantRefresh(
        tenant,
        tenantGranted.refreshToken ?? "",
      );
      expect(tenantRefreshed.status).toBe(200);
      const tenantToken = tokenSchema.parse(
        await tenantRefreshed.json(),
      ).refresh_token;
      if (tenantToken === undefined) throw new Error("no rotated token");
      const bystanderToken = await firstPartyGrant(bystander, web);

      await plantTrustedDevices(victim.id, 2);
      await plantTrustedDevices(bystander.id, 1);
      expect(await trustedDeviceCount(victim.cookie)).toBe(2);
      const liveBefore = await liveRefreshTokens(victim.id);
      expect(liveBefore).toBeGreaterThanOrEqual(2);

      const response = await call(
        "DELETE",
        `/api/directory/${victim.id}/sessions`,
        owner.cookie,
      );
      expect(response.status).toBe(200);
      expect(directoryRevokedSchema.parse(await data(response))).toEqual({
        revoked: 2,
        grantsRevoked: liveBefore,
        trustedDevicesForgotten: 2,
      });

      expect((await firstPartyRefresh(web, remembered)).ok).toBe(false);
      expect((await tenantRefresh(tenant, tenantToken)).ok).toBe(false);
      expect(await liveRefreshTokens(victim.id)).toBe(0);
      for (const cookie of victim.cookies) {
        expect(await authenticates(cookie, "cloud")).toBe(false);
      }
      expect(await trustedDeviceRows(victim.id)).toBe(0);

      expect((await firstPartyRefresh(web, bystanderToken)).status).toBe(200);
      expect(await trustedDeviceRows(bystander.id)).toBe(1);
      expect(await authenticates(bystander.cookie, "cloud")).toBe(true);

      const detail = await directoryDetail(owner, victim.id);
      expect(detail.grants.filter((grant) => grant.activeTokens > 0)).toEqual(
        [],
      );
    },
    90_000,
  );

  integrationTest(
    "on yourself keeps the current session but revokes your refresh tokens and trust",
    async () => {
      const owner = await seedOwner("soeself", 2);
      const web = await createClient(owner, {
        kind: "web",
        name: "Self web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const refreshToken = await firstPartyGrant(owner, web);
      await plantTrustedDevices(owner.id, 1);
      const liveBefore = await liveRefreshTokens(owner.id);
      expect(liveBefore).toBeGreaterThanOrEqual(1);

      const response = await call(
        "DELETE",
        `/api/directory/${owner.id}/sessions`,
        owner.cookie,
      );
      expect(response.status).toBe(200);
      expect(directoryRevokedSchema.parse(await data(response))).toEqual({
        revoked: 1,
        grantsRevoked: liveBefore,
        trustedDevicesForgotten: 1,
      });
      expect(await authenticates(owner.cookie, "cloud")).toBe(true);
      expect(await authenticates(nth(owner.cookies, 0), "cloud")).toBe(false);
      expect((await firstPartyRefresh(web, refreshToken)).ok).toBe(false);
      expect(await trustedDeviceRows(owner.id)).toBe(0);
      expect(await trustedDeviceCount(owner.cookie)).toBe(0);
    },
    60_000,
  );

  integrationTest(
    "leaves refresh tokens and trust alone when ending a single session",
    async () => {
      const owner = await seedOwner("soeone");
      const subject = await seedOwner("soeonesub", 2);
      const web = await createClient(owner, {
        kind: "web",
        name: "Single web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const refreshToken = await firstPartyGrant(subject, web);
      await plantTrustedDevices(subject.id, 1);
      const response = await call(
        "DELETE",
        `/api/directory/${subject.id}/sessions/${nth(subject.sessionIds, 0)}`,
        owner.cookie,
      );
      expect(response.status).toBe(200);
      expect(directoryRevokedSchema.parse(await data(response))).toEqual({
        revoked: 1,
      });
      expect((await firstPartyRefresh(web, refreshToken)).status).toBe(200);
      expect(await trustedDeviceRows(subject.id)).toBe(1);
    },
    60_000,
  );
});

describe("sign-in link destinations", () => {
  integrationTest(
    "accept a first-party owner client's origin but never a tenant client's, even one the owner made",
    async () => {
      const owner = await seedOwner("silowner");
      const target = await seed({ prefix: "siltarget", realm: "cloud" });
      const firstPartyOrigin = "https://firstparty-sil.example";
      await createClient(owner, {
        kind: "web",
        name: "First-party destination",
        redirectUris: [`${firstPartyOrigin}/auth/callback`],
        resources: [WEB],
      });
      const tenant = await seedTenant(owner, "signinlinkdest");
      const ownerMadeOrigin = `https://owner-made.${tenant.slug}.example`;
      const ownerMade = await createTenantClient(owner.cookie, tenant.slug, {
        kind: "web",
        name: "Owner-made tenant client",
        redirectUris: [`${ownerMadeOrigin}/callback`],
        resources: [tenant.resource],
      });
      const developerOrigin = new URL(tenant.callback).origin;

      const issue = (returnTo: string) =>
        call("POST", "/api/auth/admin/send-sign-in-link", owner.cookie, {
          userId: target.id,
          delivery: "copy",
          returnTo,
          confirmEmail: true,
        });
      const destinations = async () => {
        const response = await call(
          "GET",
          "/api/auth/admin/sign-in-link-destinations",
          owner.cookie,
        );
        expect(response.status).toBe(200);
        return z
          .array(signInLinkDestinationSchema)
          .parse(await data(response))
          .map((destination) => destination.origin);
      };

      expect((await issue(`${firstPartyOrigin}/`)).status).toBe(201);
      expect(await destinations()).toContain(firstPartyOrigin);

      for (const origin of [ownerMadeOrigin, developerOrigin]) {
        expect({ origin, status: (await issue(`${origin}/`)).status }).toEqual({
          origin,
          status: 400,
        });
        expect(await destinations()).not.toContain(origin);
      }

      // A tenant admin moves the owner-made client's redirects elsewhere.
      const movedOrigin = `https://moved.${tenant.slug}.example`;
      expect(
        (
          await call(
            "PATCH",
            tenantClientPath(tenant.slug, ownerMade.clientId),
            tenant.developer.cookie,
            { redirectUris: [`${movedOrigin}/callback`] },
          )
        ).status,
      ).toBe(200);
      for (const origin of [ownerMadeOrigin, movedOrigin]) {
        expect({ origin, status: (await issue(`${origin}/`)).status }).toEqual({
          origin,
          status: 400,
        });
        expect(await destinations()).not.toContain(origin);
      }
    },
    60_000,
  );
});

const DANGEROUS_NATIVE_REDIRECTS = [
  "javascript:alert(1)//",
  "data:text/html,x",
  "vbscript:x",
  "file:///x",
  "http://127.0.0.2/callback",
];

describe("native redirect rules on both PATCHes", () => {
  integrationTest(
    "first-party: refuses script, data, file schemes and non-exact loopback, naming the URI",
    async () => {
      const owner = await seedOwner("natfp");
      const client = await createClient(owner, {
        kind: "native",
        name: "Native rules",
        redirectUris: ["http://127.0.0.1/callback"],
        resources: [WEB],
      });
      for (const uri of DANGEROUS_NATIVE_REDIRECTS) {
        const response = await call(
          "PATCH",
          path(client.clientId),
          owner.cookie,
          {
            redirectUris: [uri],
          },
        );
        expect({ uri, status: response.status }).toEqual({ uri, status: 400 });
        expect(
          errorSchema.parse(await response.json()).error.message,
        ).toContain(uri);
      }
      expect(
        (await listedClient(owner, client.clientId))?.redirectUris,
      ).toEqual(["http://127.0.0.1/callback"]);
      const scheme = await call("PATCH", path(client.clientId), owner.cookie, {
        redirectUris: ["com.example.app:/callback"],
      });
      expect(scheme.status).toBe(200);
    },
    60_000,
  );

  integrationTest(
    "tenant: refuses script, data, file schemes and non-exact loopback, naming the URI",
    async () => {
      const owner = await seedOwner("nattn");
      const tenant = await seedTenant(owner, "nativerules");
      const native = await createTenantClient(
        tenant.developer.cookie,
        tenant.slug,
        {
          kind: "native",
          name: "Native rules",
          redirectUris: ["http://127.0.0.1/callback"],
          resources: [tenant.resource],
        },
      );
      const target = tenantClientPath(tenant.slug, native.clientId);
      for (const uri of DANGEROUS_NATIVE_REDIRECTS) {
        const response = await call("PATCH", target, tenant.developer.cookie, {
          redirectUris: [uri],
        });
        expect({ uri, status: response.status }).toEqual({ uri, status: 400 });
        expect(
          errorSchema.parse(await response.json()).error.message,
        ).toContain(uri);
      }
      expect(
        (await tenantClientSummary(owner.cookie, tenant.slug, native.clientId))
          ?.redirectUris,
      ).toEqual(["http://127.0.0.1/callback"]);
      const scheme = await call("PATCH", target, tenant.developer.cookie, {
        redirectUris: ["com.example.app:/callback"],
      });
      expect(scheme.status).toBe(200);
    },
    60_000,
  );
});

describe("an invalid PATCH applies nothing", () => {
  integrationTest(
    "first-party: a valid name beside an invalid field leaves the client as it was",
    async () => {
      const owner = await seedOwner("atomfp");
      const web = await createClient(owner, {
        kind: "web",
        name: "Atomic web",
        redirectUris: [WEB_CALLBACK],
        resources: [WEB],
      });
      const refreshToken = await firstPartyGrant(owner, web);
      const before = await listedClient(owner, web.clientId);
      expect(before?.activeGrants).toBe(1);
      for (const body of [
        { name: "Changed", resources: [WEB, "https://unknown.example/api"] },
        { name: "Changed", redirectUris: ["http://denizlg24.com/callback"] },
        { disabled: true, resources: ["https://unknown.example/api"] },
      ]) {
        await expectError(
          await call("PATCH", path(web.clientId), owner.cookie, body),
          400,
        );
        expect(await listedClient(owner, web.clientId)).toEqual(before);
      }
      expect((await firstPartyRefresh(web, refreshToken)).status).toBe(200);
    },
    60_000,
  );

  integrationTest(
    "tenant: a valid name beside an invalid field leaves the client as it was",
    async () => {
      const owner = await seedOwner("atomtn");
      const tenant = await seedTenant(owner, "atomictenant");
      const user = await seed({ prefix: "atomtnuser", realm: "public" });
      const grant = await tenantGrant(user, tenant, { expectConsent: true });
      const before = await tenantClientSummary(
        owner.cookie,
        tenant.slug,
        tenant.client.clientId,
      );
      expect(before?.activeGrants).toBe(1);
      const target = tenantClientPath(tenant.slug, tenant.client.clientId);
      for (const body of [
        { name: "Changed", resources: [tenant.resource, WEB] },
        { name: "Changed", redirectUris: ["javascript:alert(1)//"] },
        { disabled: true, resources: ["https://unknown.example/api"] },
      ]) {
        await expectError(
          await call("PATCH", target, tenant.developer.cookie, body),
          400,
        );
        expect(
          await tenantClientSummary(
            owner.cookie,
            tenant.slug,
            tenant.client.clientId,
          ),
        ).toEqual(before);
      }
      expect(
        (await tenantRefresh(tenant, grant.refreshToken ?? "")).status,
      ).toBe(200);
    },
    60_000,
  );
});
