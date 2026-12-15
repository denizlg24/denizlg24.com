import { afterAll, describe, expect, it } from "bun:test";
import { createAccessTokenVerifier } from "@repo/cloud-auth-client/resource";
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
  authOauthResource,
  authPasskey,
  authTenant,
  authVerification,
} from "@repo/cloud-core/db/schema";
import {
  audiencePersonSchema,
  audienceSchema,
  directoryUserSchema,
  invitationInfoSchema,
  inviteAudienceResultSchema,
} from "@repo/schemas/cloud";
import { and, eq, gt, sql } from "drizzle-orm";
import { createLocalJWKSet } from "jose";
import { z } from "zod";
import { createCloudApiApp } from "../app";
import { createCloudAuth } from "./better-auth";
import { tenantAccess } from "./tenancy";

const integrationUrl = process.env.CLOUD_AUTH_FLOW_TEST_DATABASE_URL;
const integrationTest = integrationUrl ? it : it.skip;

const AUTH_SECRET =
  "integration-better-auth-secret-that-is-at-least-32-characters";
const API = "https://api.denizlg24.com";
const ISSUER = `${API}/api/auth`;
const AUTH_APP = "https://auth.denizlg24.com";
const WEB = "https://denizlg24.com";
const MCP = "https://mcp.denizlg24.com/mcp";
const STATUS = "https://status.denizlg24.com";
const MACROS = "https://macros.denizlg24.com";
const ACME_API = "https://api.acme.example";
const ACME_CALLBACK = "https://app.acme.example/auth/callback";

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
const credentialsSchema = z.object({
  data: z.object({ clientId: z.string(), clientSecret: z.string().nullable() }),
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

let integrationDb: ReturnType<typeof createDb> | undefined;

afterAll(async () => {
  if (integrationDb) await integrationDb.$client.end({ timeout: 5 });
});

describe("deniz auth tenants", () => {
  integrationTest(
    "admits public accounts to a tenant's apps and nowhere else",
    async () => {
      if (!integrationUrl) throw new Error("unreachable");
      if (!new URL(integrationUrl).pathname.endsWith("_auth_test")) {
        throw new Error("Integration database name must end in _auth_test");
      }
      const db = createDb(integrationUrl, { max: 1 });
      integrationDb = db;
      await db.execute(
        sql`TRUNCATE TABLE ${authAudience}, ${authVerification}, ${authUser}, ${users}, ${authOauthClient}, ${authOauthResource}, ${authJwks}, ${authTenant} CASCADE`,
      );

      const auth = createCloudAuth({
        baseURL: API,
        cookieDomain: ".denizlg24.com",
        db,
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
            speech: "http://localhost:3013",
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
      const request = (path: string, init: RequestInit = {}) =>
        app.request(`${API}${path}`, init);
      const json = (
        method: string,
        path: string,
        cookie: string,
        body?: unknown,
      ) =>
        request(path, {
          method,
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Cookie: cookie,
            Origin: AUTH_APP,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const tokenRequest = (
        params: Record<string, string>,
        authorization?: string,
      ) =>
        request("/api/auth/oauth2/token", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            ...(authorization ? { Authorization: authorization } : {}),
          },
          body: new URLSearchParams(params),
        });

      const seed = async (input: {
        username: string;
        realm: "cloud" | "public";
        superuser?: boolean;
        twoFactor: boolean;
        emailVerified: boolean;
      }): Promise<{ id: string; cookie: string }> => {
        const id = crypto.randomUUID();
        const password = `${input.username}-password-123`;
        const hash = await Bun.password.hash(password, {
          algorithm: "argon2id",
          memoryCost: 65_536,
          timeCost: 3,
        });
        const now = new Date();
        await db.insert(authUser).values({
          id,
          createdAt: now,
          displayUsername: input.username,
          email: `${input.username}@example.com`,
          emailVerified: input.emailVerified,
          name: input.username,
          realm: input.realm,
          role: input.superuser ? "admin" : "user",
          status: "active",
          twoFactorEnabled: false,
          updatedAt: now,
          username: input.username,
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
            email: `${input.username}@example.com`,
            passwordHash: hash,
            role: input.superuser ? "superuser" : "user",
            status: "active",
            totpEnabled: true,
            updatedAt: now,
            username: input.username,
          });
        }
        const signIn = await auth.api.signInUsername({
          body: { password, username: input.username },
          returnHeaders: true,
        });
        if (input.twoFactor) {
          await db
            .update(authUser)
            .set({ twoFactorEnabled: true })
            .where(eq(authUser.id, id));
        }
        return { id, cookie: cookieHeader(signIn.headers) };
      };

      const owner = await seed({
        username: "owner",
        realm: "cloud",
        superuser: true,
        twoFactor: true,
        emailVerified: true,
      });
      const developer = await seed({
        username: "dev",
        realm: "public",
        twoFactor: true,
        emailVerified: true,
      });
      const alice = await seed({
        username: "alice",
        realm: "public",
        twoFactor: false,
        emailVerified: true,
      });
      const bob = await seed({
        username: "bob",
        realm: "public",
        twoFactor: false,
        emailVerified: false,
      });

      // --- Tenants are the owner's to create. ---------------------------------
      expect(
        (
          await json("POST", "/api/tenants", developer.cookie, {
            slug: "acme",
            name: "Acme",
          })
        ).status,
      ).toBe(403);
      const noOrigin = await request("/api/tenants", {
        method: "POST",
        headers: { "Content-Type": "text/plain", Cookie: owner.cookie },
        body: JSON.stringify({ slug: "acme", name: "Acme" }),
      });
      expect(noOrigin.status).toBe(403);
      const createdTenant = await json("POST", "/api/tenants", owner.cookie, {
        slug: "acme",
        name: "Acme",
        signup: "open",
      });
      expect(createdTenant.status).toBe(201);
      const tenant = z
        .object({ data: z.object({ id: z.string(), mfa: z.string() }) })
        .parse(await createdTenant.json()).data;
      expect(tenant.mfa).toBe("optional");

      // A tenant someone does not manage reads as missing.
      expect(
        (await json("GET", "/api/tenants/acme", developer.cookie)).status,
      ).toBe(404);
      expect(
        (
          await json("POST", "/api/tenants/acme/members", owner.cookie, {
            account: "dev",
            role: "owner",
          })
        ).status,
      ).toBe(201);
      const developerTenants = z
        .object({
          data: z.array(z.object({ slug: z.string(), access: z.string() })),
        })
        .parse(
          await (await json("GET", "/api/tenants", developer.cookie)).json(),
        );
      expect(developerTenants.data).toEqual([
        expect.objectContaining({ slug: "acme", access: "owner" }),
      ]);

      // The only owner cannot be demoted by anyone but the service owner.
      expect(
        (
          await json("POST", "/api/tenants/acme/members", developer.cookie, {
            account: "dev",
            role: "admin",
          })
        ).status,
      ).toBe(409);
      // Device trust belongs to every account, public ones included.
      expect(
        (await json("GET", "/api/auth/trusted-devices", alice.cookie)).status,
      ).toBe(200);

      // --- The developer registers an API and clients. ------------------------
      expect(
        (
          await json("POST", "/api/tenants/acme/resources", developer.cookie, {
            identifier: ACME_API,
            name: "Acme API",
          })
        ).status,
      ).toBe(201);
      // The owner's own domain is not the tenant's to claim.
      expect(
        (
          await json("POST", "/api/tenants/acme/resources", developer.cookie, {
            identifier: "https://storage.denizlg24.com",
            name: "Squatted",
          })
        ).status,
      ).toBe(400);
      // A first-party resource is not the tenant's to bind.
      expect(
        (
          await json("POST", "/api/tenants/acme/clients", developer.cookie, {
            kind: "web",
            name: "Acme web",
            redirectUris: [ACME_CALLBACK],
            resources: [WEB],
          })
        ).status,
      ).toBe(400);
      const webClientResponse = await json(
        "POST",
        "/api/tenants/acme/clients",
        developer.cookie,
        {
          kind: "web",
          name: "Acme web",
          redirectUris: [ACME_CALLBACK],
          resources: [ACME_API],
        },
      );
      expect(webClientResponse.status).toBe(201);
      const acmeWeb = credentialsSchema.parse(
        await webClientResponse.json(),
      ).data;
      expect(acmeWeb.clientSecret).toBeString();

      // The owner's first-party view does not list tenant clients.
      const firstParty = z
        .object({
          data: z.object({
            clients: z.array(z.object({ clientId: z.string() })),
            resources: z.array(z.object({ identifier: z.string() })),
          }),
        })
        .parse(
          await (await json("GET", "/api/oauth/clients", owner.cookie)).json(),
        );
      expect(
        firstParty.data.clients.map((client) => client.clientId),
      ).not.toContain(acmeWeb.clientId);
      expect(
        firstParty.data.resources.map((resource) => resource.identifier),
      ).not.toContain(ACME_API);

      const publicView = await request(
        `/api/public/tenants/client/${acmeWeb.clientId}`,
      );
      expect(publicView.status).toBe(200);
      expect(
        z
          .object({ data: z.object({ name: z.string() }) })
          .parse(await publicView.json()).data.name,
      ).toBe("Acme");

      // --- A public account signs in to the tenant's app. ---------------------
      const jwks = z
        .object({ keys: z.array(z.record(z.string(), z.unknown())) })
        .parse(await (await request("/api/auth/jwks")).json());
      const verifyAcme = createAccessTokenVerifier({
        issuer: ISSUER,
        audience: ACME_API,
        keys: createLocalJWKSet(jwks),
      });

      const authorize = async (
        cookie: string,
        clientId: string,
        resource: string,
      ) => {
        const flow = await pkce();
        const query = new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: ACME_CALLBACK,
          scope: "openid offline_access",
          resource,
          state: "acme-state",
          code_challenge: flow.challenge,
          code_challenge_method: "S256",
        });
        const response = await request(`/api/auth/oauth2/authorize?${query}`, {
          headers: { Cookie: cookie },
        });
        return { response, flow };
      };
      const refusal = (response: Response) => {
        expect(response.status).toBe(302);
        const location = new URL(response.headers.get("Location") ?? "");
        expect(`${location.origin}${location.pathname}`).toBe(
          `${AUTH_APP}/login`,
        );
        // The original request rides along so the auth app can resume it.
        expect(location.searchParams.get("client_id")).not.toBeNull();
        return location.searchParams.get("reason");
      };
      const signInToAcme = async (cookie: string, expectConsent: boolean) => {
        const { response, flow } = await authorize(
          cookie,
          acmeWeb.clientId,
          ACME_API,
        );
        expect(response.status).toBe(302);
        const location = new URL(response.headers.get("Location") ?? "");
        // Someone else's app always asks the first time, and remembers the answer.
        expect(location.pathname).toBe(
          expectConsent ? "/consent" : "/auth/callback",
        );
        let callback = location;
        if (expectConsent) {
          const consent = await json(
            "POST",
            "/api/auth/oauth2/consent",
            cookie,
            {
              accept: true,
              oauth_query: location.search.slice(1),
            },
          );
          expect(consent.status).toBe(200);
          callback = new URL(redirectSchema.parse(await consent.json()).url);
        }
        const exchanged = await tokenRequest(
          {
            grant_type: "authorization_code",
            code: callback.searchParams.get("code") ?? "",
            code_verifier: flow.verifier,
            redirect_uri: ACME_CALLBACK,
            resource: ACME_API,
          },
          basic(acmeWeb.clientId, acmeWeb.clientSecret),
        );
        expect(exchanged.status).toBe(200);
        return tokenSchema.parse(await exchanged.json());
      };

      const aliceTokens = await signInToAcme(alice.cookie, true);
      const aliceAccess = await verifyAcme(aliceTokens.access_token);
      expect(aliceAccess?.subject).toBe(alice.id);
      expect(aliceAccess?.claims.tenant).toBe(tenant.id);
      expect(aliceAccess?.claims.superuser).toBeUndefined();

      // A public account is not a cloud user, by cookie or by token.
      expect(
        (await request("/api/me", { headers: { Cookie: alice.cookie } }))
          .status,
      ).toBe(401);
      expect(
        (
          await request("/api/me", {
            headers: { Authorization: `Bearer ${aliceTokens.access_token}` },
          })
        ).status,
      ).toBe(401);

      // Nor can it reach a first-party client.
      const webClient = await json("POST", "/api/oauth/clients", owner.cookie, {
        kind: "web",
        name: "denizlg24.com",
        redirectUris: [`${WEB}/auth/callback`],
        resources: [WEB],
      });
      const firstPartyWeb = credentialsSchema.parse(
        await webClient.json(),
      ).data;

      // --- What the sign-in page may learn about a client, signed out. --------
      const publicClientSchema = z.object({
        client_id: z.string(),
        client_name: z.string().optional(),
        client_uri: z.string().optional(),
        logo_uri: z.string().optional(),
        resources: z.array(
          z.object({ identifier: z.string(), name: z.string() }),
        ),
      });
      const notFoundSchema = z.object({
        error: z.object({ code: z.string() }),
      });
      const publicClient = (clientId: string) =>
        request(`/api/public/clients/${encodeURIComponent(clientId)}`);

      const acmeClientResponse = await publicClient(acmeWeb.clientId);
      expect(acmeClientResponse.status).toBe(200);
      const acmeClientBody: unknown = await acmeClientResponse.json();
      expect(acmeClientBody).not.toHaveProperty("data");
      const acmeClient = publicClientSchema.parse(acmeClientBody);
      expect(acmeClient.client_id).toBe(acmeWeb.clientId);
      expect(acmeClient.client_name).toBe("Acme web");
      expect(acmeClient.resources).toEqual([
        { identifier: ACME_API, name: "Acme API" },
      ]);

      const firstPartyClient = publicClientSchema.parse(
        await (await publicClient(firstPartyWeb.clientId)).json(),
      );
      expect(firstPartyClient.client_id).toBe(firstPartyWeb.clientId);
      expect(firstPartyClient.client_name).toBe("denizlg24.com");
      expect(
        firstPartyClient.resources.map((resource) => resource.identifier),
      ).toEqual([WEB]);

      const bareClientId = `bare-${crypto.randomUUID()}`;
      await db.insert(authOauthClient).values({
        id: crypto.randomUUID(),
        clientId: bareClientId,
        name: "Bare client",
        uri: "https://bare.example",
        icon: "https://bare.example/logo.png",
        redirectUris: ["https://bare.example/callback"],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const bareResponse = await publicClient(bareClientId);
      expect(bareResponse.status).toBe(200);
      expect(publicClientSchema.parse(await bareResponse.json())).toEqual({
        client_id: bareClientId,
        client_name: "Bare client",
        client_uri: "https://bare.example",
        logo_uri: "https://bare.example/logo.png",
        resources: [],
      });

      const unknownClient = await publicClient("no-such-client");
      expect(unknownClient.status).toBe(404);
      expect(notFoundSchema.parse(await unknownClient.json()).error.code).toBe(
        "NOT_FOUND",
      );
      await db
        .update(authOauthClient)
        .set({ disabled: true })
        .where(eq(authOauthClient.clientId, bareClientId));
      const disabledClient = await publicClient(bareClientId);
      expect(disabledClient.status).toBe(404);
      expect(notFoundSchema.parse(await disabledClient.json()).error.code).toBe(
        "NOT_FOUND",
      );

      const refused = await authorize(
        alice.cookie,
        firstPartyWeb.clientId,
        WEB,
      );
      expect(refusal(refused.response)).toBe("FORBIDDEN");

      // The owner using someone's app gets a tenant token, never a superuser one.
      const ownerTokens = await signInToAcme(owner.cookie, true);
      const ownerAccess = await verifyAcme(ownerTokens.access_token);
      expect(ownerAccess?.claims.tenant).toBe(tenant.id);
      expect(ownerAccess?.claims.superuser).toBeUndefined();

      // --- Policy gates hold at authorize and at refresh. ---------------------
      const refresh = (refreshToken: string) =>
        tokenRequest(
          {
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            resource: ACME_API,
          },
          basic(acmeWeb.clientId, acmeWeb.clientSecret),
        );

      const bobAttempt = await authorize(
        bob.cookie,
        acmeWeb.clientId,
        ACME_API,
      );
      expect(refusal(bobAttempt.response)).toBe("EMAIL_VERIFICATION_REQUIRED");

      expect(
        (
          await json("PATCH", "/api/tenants/acme", developer.cookie, {
            mfa: "required",
          })
        ).status,
      ).toBe(200);
      const mfaAttempt = await authorize(
        alice.cookie,
        acmeWeb.clientId,
        ACME_API,
      );
      expect(refusal(mfaAttempt.response)).toBe("MFA_ENROLLMENT_REQUIRED");
      expect((await refresh(aliceTokens.refresh_token ?? "")).ok).toBe(false);
      await json("PATCH", "/api/tenants/acme", developer.cookie, {
        mfa: "optional",
      });

      const aliceAgain = await signInToAcme(alice.cookie, false);
      const blocked = await json(
        "POST",
        `/api/tenants/acme/users/${alice.id}/block`,
        developer.cookie,
        { reason: "abuse" },
      );
      expect(blocked.status).toBe(200);
      expect((await refresh(aliceAgain.refresh_token ?? "")).ok).toBe(false);
      const blockedAttempt = await authorize(
        alice.cookie,
        acmeWeb.clientId,
        ACME_API,
      );
      expect(refusal(blockedAttempt.response)).toBe("TENANT_ACCESS_BLOCKED");
      await json(
        "DELETE",
        `/api/tenants/acme/users/${alice.id}/block`,
        developer.cookie,
      );

      // Only the service owner disables a tenant; doing so stops every refresh.
      // Blocking revoked her grants and forgot her consent, so she is asked again.
      const aliceThird = await signInToAcme(alice.cookie, true);
      expect(
        (
          await json("PATCH", "/api/tenants/acme", developer.cookie, {
            disabled: true,
          })
        ).status,
      ).toBe(403);
      await json("PATCH", "/api/tenants/acme", owner.cookie, {
        disabled: true,
      });
      expect((await refresh(aliceThird.refresh_token ?? "")).ok).toBe(false);
      await json("PATCH", "/api/tenants/acme", owner.cookie, {
        disabled: false,
      });

      // --- What the tenant and the person can see. ----------------------------
      const userList = z
        .object({
          data: z.object({
            total: z.number(),
            users: z.array(z.object({ id: z.string(), blocked: z.boolean() })),
          }),
        })
        .parse(
          await (
            await json("GET", "/api/tenants/acme/users", developer.cookie)
          ).json(),
        );
      expect(userList.data.users.map((user) => user.id)).toContain(alice.id);

      const aliceApps = z
        .object({
          data: z.array(
            z.object({
              clientId: z.string(),
              tenant: z.object({ slug: z.string() }).nullable(),
            }),
          ),
        })
        .parse(
          await (await json("GET", "/api/account/apps", alice.cookie)).json(),
        );
      expect(aliceApps.data).toEqual([
        expect.objectContaining({
          clientId: acmeWeb.clientId,
          tenant: expect.objectContaining({ slug: "acme" }),
        }),
      ]);
      const aliceFourth = await signInToAcme(alice.cookie, false);
      expect(
        (
          await json(
            "DELETE",
            `/api/account/apps/${acmeWeb.clientId}`,
            alice.cookie,
          )
        ).status,
      ).toBe(200);
      expect((await refresh(aliceFourth.refresh_token ?? "")).ok).toBe(false);

      // --- A tenant's service client acts as the tenant. ----------------------
      const serviceResponse = await json(
        "POST",
        "/api/tenants/acme/clients",
        developer.cookie,
        { kind: "service", name: "Acme worker", resources: [ACME_API] },
      );
      expect(serviceResponse.status).toBe(201);
      const service = credentialsSchema.parse(
        await serviceResponse.json(),
      ).data;
      const machine = await tokenRequest(
        {
          grant_type: "client_credentials",
          resource: ACME_API,
          scope: "service",
        },
        basic(service.clientId, service.clientSecret),
      );
      expect(machine.status).toBe(200);
      const machineAccess = await verifyAcme(
        tokenSchema.parse(await machine.json()).access_token,
      );
      expect(machineAccess?.machine).toBe(true);
      expect(machineAccess?.claims.tenant).toBe(tenant.id);
      expect(machineAccess?.claims.superuser).toBeUndefined();

      // One audience controls two apps. Removing an email affects both on
      // their next authorization, and stops an already-issued grant refreshing.
      const listPolicy = {
        name: "Friends",
        access: "emails",
        emails: [" Friend@Example.com "],
        mfa: "optional",
      };
      expect(
        (await json("POST", "/api/audiences", developer.cookie, listPolicy))
          .status,
      ).toBe(403);
      const createdAudience = await json(
        "POST",
        "/api/audiences",
        owner.cookie,
        listPolicy,
      );
      expect(createdAudience.status).toBe(201);
      const audience = z
        .object({ data: audienceSchema })
        .parse(await createdAudience.json()).data;
      expect(audience.emails).toEqual(["friend@example.com"]);
      const secondApp = await json("POST", "/api/tenants", owner.cookie, {
        name: "Stream",
        slug: "stream",
        signup: "invite",
        audienceId: audience.id,
      });
      expect(secondApp.status).toBe(201);
      expect(
        (
          await json("POST", "/api/tenants/stream/resources", owner.cookie, {
            identifier: "https://stream.denizlg24.com",
            name: "Stream",
          })
        ).status,
      ).toBe(201);
      const secondTenantId = z
        .object({ data: z.object({ id: z.string() }) })
        .parse(await secondApp.json()).data.id;
      const assign = (slug: string) =>
        json("PUT", `/api/audiences/apps/${slug}`, owner.cookie, {
          audienceId: audience.id,
        });
      expect((await assign("acme")).status).toBe(200);

      const policies = z
        .object({ data: z.array(audienceSchema) })
        .parse(
          await (await json("GET", "/api/audiences", owner.cookie)).json(),
        );
      expect(policies.data[0]?.apps.map((app) => app.slug)).toEqual([
        "acme",
        "stream",
      ]);
      expect(
        refusal(
          (await authorize(alice.cookie, acmeWeb.clientId, ACME_API)).response,
        ),
      ).toBe("TENANT_ACCESS_BLOCKED");
      const invites = "/api/audiences/apps/acme/invitations";
      const input = {
        email: "friend@example.com",
        clientId: acmeWeb.clientId,
        destination: "https://app.acme.example/auth/login",
      };
      expect(
        (
          await json("POST", invites, owner.cookie, {
            ...input,
            destination: "https://other.example",
          })
        ).status,
      ).toBe(400);
      const inviteResponseSchema = z.object({
        data: inviteAudienceResultSchema,
      });
      const invite = async (email: string, status: 200 | 201) => {
        const issuedFrom = Date.now();
        const response = await json("POST", invites, owner.cookie, {
          ...input,
          email,
        });
        const issuedTo = Date.now();
        expect(response.status).toBe(status);
        const result = inviteResponseSchema.parse(await response.json()).data;
        return { result, issuedFrom, issuedTo };
      };
      const invited = async (email: string) => {
        const { result, issuedFrom, issuedTo } = await invite(email, 201);
        if (result.status !== "invited") {
          throw new Error(`${email} came back as ${result.status}`);
        }
        return { ...result, issuedFrom, issuedTo };
      };
      const alreadyAnAccount = async (email: string) => {
        const { result } = await invite(email, 200);
        if (result.status !== "account") {
          throw new Error(`${email} came back as ${result.status}`);
        }
        return result;
      };
      // The raw list, without audienceSchema's sorting transform.
      const currentAudience = async () => {
        const list = z
          .object({
            data: z.array(
              audienceSchema.extend({ emails: z.array(z.string()) }),
            ),
          })
          .parse(
            await (await json("GET", "/api/audiences", owner.cookie)).json(),
          ).data;
        const found = list.find((entry) => entry.id === audience.id);
        if (!found) throw new Error("The Friends audience is gone");
        return found;
      };
      const invitationRows = async (email: string) =>
        (
          await db.query.authAudienceInvite.findMany({
            where: eq(authAudienceInvite.email, email),
          })
        ).length;
      const errorSchema = z.object({
        error: z.object({ code: z.string(), message: z.string() }),
      });
      const expectInvalidInvitation = async (response: Response) => {
        expect(response.status).toBe(404);
        expect(errorSchema.parse(await response.json()).error.code).toBe(
          "INVALID_INVITATION",
        );
      };
      const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
      const SLACK_MS = 60_000;

      // Inviting an address the audience does not list yet adds it to the list.
      const outsider = await invited("outsider@example.com");
      expect(outsider.addedTo).toBe(audience.name);
      expect(outsider.token).toMatch(/^[0-9a-f]{64}$/);
      const outsiderExpiry = Date.parse(outsider.expiresAt);
      expect(outsiderExpiry).toBeGreaterThanOrEqual(
        outsider.issuedFrom + SEVEN_DAYS_MS - SLACK_MS,
      );
      expect(outsiderExpiry).toBeLessThanOrEqual(
        outsider.issuedTo + SEVEN_DAYS_MS + SLACK_MS,
      );
      const early = await invited("early@example.com");
      expect(early.addedTo).toBe(audience.name);
      expect(early.token).toMatch(/^[0-9a-f]{64}$/);
      expect((await invited("outsider@example.com")).addedTo).toBeNull();
      const widened = await currentAudience();
      expect(widened.emails).toEqual([
        "early@example.com",
        "friend@example.com",
        "outsider@example.com",
      ]);
      expect(widened.version).toBe(audience.version + 2);

      // The app's detail lists where each pending invitation leads.
      const acmeDetail = z
        .object({
          data: z.object({
            invitations: z.array(
              z.object({
                email: z.string(),
                clientId: z.string(),
                destination: z.string(),
              }),
            ),
          }),
        })
        .parse(
          await (await json("GET", "/api/tenants/acme", owner.cookie)).json(),
        ).data;
      expect(
        acmeDetail.invitations.filter(
          (invitation) => invitation.email === "early@example.com",
        ),
      ).toEqual([
        {
          email: "early@example.com",
          clientId: acmeWeb.clientId,
          destination: input.destination,
        },
      ]);

      const issue = async () => {
        const issued = await invited(input.email);
        expect(issued.addedTo).toBeNull();
        expect(issued.token).toMatch(/^[0-9a-f]{64}$/);
        return issued.token;
      };
      const preview = (token: string) =>
        json("POST", "/api/public/invitations/preview", "", { token });
      await expectInvalidInvitation(await preview("0123456789"));
      const expired = await issue();
      await db
        .update(authAudienceInvite)
        .set({ expiresAt: new Date(0) })
        .where(eq(authAudienceInvite.email, input.email));
      await expectInvalidInvitation(await preview(expired));
      const cancelled = await issue();
      const pending = await db.query.authAudienceInvite.findFirst({
        where: and(
          eq(authAudienceInvite.email, input.email),
          gt(authAudienceInvite.expiresAt, new Date()),
        ),
      });
      expect(
        (await json("DELETE", `${invites}/${pending?.id}`, owner.cookie))
          .status,
      ).toBe(200);
      await expectInvalidInvitation(await preview(cancelled));
      const token = await issue();
      const info = z
        .object({ data: invitationInfoSchema })
        .parse(await (await preview(token)).json()).data;
      expect(info).toMatchObject({
        email: input.email,
        destination: input.destination,
        mfa: "optional",
        appName: "Acme",
      });
      const password = "friend onboarding password";
      const accept = () =>
        json("POST", "/api/public/invitations/accept", "", { token, password });
      expect(
        (await Promise.all([accept(), accept()])).map((r) => r.status).sort(),
      ).toEqual([200, 404]);

      // Once the address has an account, inviting it only confirms the listing.
      const friendRowsBefore = await invitationRows(input.email);
      expect((await alreadyAnAccount(input.email)).addedTo).toBeNull();
      expect(await invitationRows(input.email)).toBe(friendRowsBefore);
      const aliceListed = await alreadyAnAccount("alice@example.com");
      expect(aliceListed.addedTo).toBe(audience.name);
      expect(await invitationRows("alice@example.com")).toBe(0);
      expect((await currentAudience()).emails).toContain("alice@example.com");

      // Everyone with an account or a place on a list, sorted by address.
      expect(
        (await json("GET", "/api/audiences/people", developer.cookie)).status,
      ).toBe(403);
      const people = z
        .object({ data: z.array(audiencePersonSchema) })
        .parse(
          await (
            await json("GET", "/api/audiences/people", owner.cookie)
          ).json(),
        ).data;
      expect(people.map((person) => person.email)).toEqual([
        "alice@example.com",
        "bob@example.com",
        "dev@example.com",
        "early@example.com",
        "friend@example.com",
        "outsider@example.com",
        "owner@example.com",
      ]);
      expect(people).toEqual([
        expect.objectContaining({
          email: "alice@example.com",
          account: true,
          audiences: [audience.name],
        }),
        expect.objectContaining({
          email: "bob@example.com",
          account: true,
          audiences: [],
        }),
        expect.objectContaining({
          email: "dev@example.com",
          account: true,
          audiences: [],
        }),
        {
          email: "early@example.com",
          name: null,
          account: false,
          audiences: [audience.name],
        },
        expect.objectContaining({
          email: "friend@example.com",
          account: true,
          audiences: [audience.name],
        }),
        {
          email: "outsider@example.com",
          name: null,
          account: false,
          audiences: [audience.name],
        },
        expect.objectContaining({
          email: "owner@example.com",
          account: true,
          audiences: [],
        }),
      ]);

      const signIn = await json("POST", "/api/auth/sign-in/email", "", {
        email: input.email,
        password,
      });
      expect(signIn.status).toBe(200);
      const friendTokens = await signInToAcme(
        cookieHeader(signIn.headers),
        true,
      );
      const friendAccess = await verifyAcme(friendTokens.access_token);
      expect(friendAccess?.claims.app_audience).toBe(audience.id);
      expect(friendAccess?.claims.superuser).toBeUndefined();
      const friendId = friendAccess?.subject ?? "";
      expect(await tenantAccess(db, secondTenantId, friendId)).toEqual({
        ok: true,
        audienceId: audience.id,
      });

      // --- The owner's directory of every account, cloud and public. ---------
      // A second grant on the same tenant must not list Acme twice.
      await signInToAcme(cookieHeader(signIn.headers), false);
      // The owner signs in to a first-party client, so it holds a grant there.
      const ownerWebFlow = await pkce();
      const ownerWebAuthorize = await request(
        `/api/auth/oauth2/authorize?${new URLSearchParams({
          response_type: "code",
          client_id: firstPartyWeb.clientId,
          redirect_uri: `${WEB}/auth/callback`,
          scope: "openid offline_access",
          resource: WEB,
          state: "web-state",
          code_challenge: ownerWebFlow.challenge,
          code_challenge_method: "S256",
        })}`,
        { headers: { Cookie: owner.cookie } },
      );
      expect(ownerWebAuthorize.status).toBe(302);
      let ownerWebCallback = new URL(
        ownerWebAuthorize.headers.get("Location") ?? "",
      );
      if (ownerWebCallback.pathname === "/consent") {
        const consent = await json(
          "POST",
          "/api/auth/oauth2/consent",
          owner.cookie,
          { accept: true, oauth_query: ownerWebCallback.search.slice(1) },
        );
        expect(consent.status).toBe(200);
        ownerWebCallback = new URL(
          redirectSchema.parse(await consent.json()).url,
        );
      }
      expect(`${ownerWebCallback.origin}${ownerWebCallback.pathname}`).toBe(
        `${WEB}/auth/callback`,
      );
      const ownerWebTokens = await tokenRequest(
        {
          grant_type: "authorization_code",
          code: ownerWebCallback.searchParams.get("code") ?? "",
          code_verifier: ownerWebFlow.verifier,
          redirect_uri: `${WEB}/auth/callback`,
          resource: WEB,
        },
        basic(firstPartyWeb.clientId, firstPartyWeb.clientSecret),
      );
      expect(ownerWebTokens.status).toBe(200);

      // Alice is on a second list too.
      expect(
        (
          await json("POST", "/api/audiences", owner.cookie, {
            name: "Close friends",
            access: "emails",
            emails: ["alice@example.com"],
            mfa: "optional",
          })
        ).status,
      ).toBe(201);
      // Two passkeys for alice, none for anyone else.
      for (const n of [1, 2]) {
        await db.insert(authPasskey).values({
          id: `passkey-${n}-${alice.id}`,
          name: `Key ${n}`,
          publicKey: `public-key-${n}`,
          userId: alice.id,
          credentialID: `credential-${n}-${alice.id}`,
          counter: 0,
          deviceType: "multiDevice",
          backedUp: true,
        });
      }
      // An account that never signed in, created last.
      const dormantId = crypto.randomUUID();
      const dormantCreated = new Date(Date.now() + 60_000);
      await db.insert(authUser).values({
        id: dormantId,
        createdAt: dormantCreated,
        displayUsername: "dormant",
        email: "dormant@example.com",
        emailVerified: true,
        name: "dormant",
        realm: "public",
        role: "user",
        status: "active",
        twoFactorEnabled: false,
        updatedAt: dormantCreated,
        username: "dormant",
      });

      expect(
        (
          await request("/api/directory", {
            headers: { Accept: "application/json" },
          })
        ).status,
      ).toBe(401);
      const developerDirectory = await json(
        "GET",
        "/api/directory",
        developer.cookie,
      );
      expect(developerDirectory.status).toBe(403);
      expect(
        notFoundSchema.parse(await developerDirectory.json()).error.code,
      ).toBe("FORBIDDEN");

      const directoryResponse = await json(
        "GET",
        "/api/directory",
        owner.cookie,
      );
      expect(directoryResponse.status).toBe(200);
      const directory = z
        .object({ data: z.array(directoryUserSchema) })
        .parse(await directoryResponse.json()).data;
      expect(directory.map((entry) => entry.id)).toEqual([
        dormantId,
        friendId,
        bob.id,
        alice.id,
        developer.id,
        owner.id,
      ]);
      const entry = (id: string) => {
        const found = directory.find((row) => row.id === id);
        if (!found) throw new Error(`${id} is missing from the directory`);
        return found;
      };
      const friendRow = await db.query.authUser.findFirst({
        where: eq(authUser.id, friendId),
      });
      if (!friendRow) throw new Error("The friend has no auth_user row");
      expect(
        directory.map((row) => ({
          id: row.id,
          realm: row.realm,
          twoFactorEnabled: row.twoFactorEnabled,
        })),
      ).toEqual([
        { id: dormantId, realm: "public", twoFactorEnabled: false },
        {
          id: friendId,
          realm: friendRow.realm,
          twoFactorEnabled: friendRow.twoFactorEnabled === true,
        },
        { id: bob.id, realm: "public", twoFactorEnabled: false },
        { id: alice.id, realm: "public", twoFactorEnabled: false },
        { id: developer.id, realm: "public", twoFactorEnabled: true },
        { id: owner.id, realm: "cloud", twoFactorEnabled: true },
      ]);
      expect(directory.map((row) => [row.id, row.passkeys])).toEqual([
        [dormantId, 0],
        [friendId, 0],
        [bob.id, 0],
        [alice.id, 2],
        [developer.id, 0],
        [owner.id, 0],
      ]);

      expect(entry(friendId).apps).toEqual(["Acme"]);
      expect(entry(alice.id).apps).toEqual([]);
      expect(entry(bob.id).apps).toEqual([]);
      expect(entry(developer.id).apps).toEqual([]);
      expect(entry(dormantId).apps).toEqual([]);
      const ownerApps = entry(owner.id).apps;
      expect(ownerApps).toContain("denizlg24.com");
      expect(ownerApps).toEqual([...new Set(ownerApps)].sort());

      expect([...entry(alice.id).audiences].sort()).toEqual([
        "Close friends",
        audience.name,
      ]);
      expect(entry(friendId).audiences).toEqual([audience.name]);
      expect(entry(bob.id).audiences).toEqual([]);
      expect(entry(developer.id).audiences).toEqual([]);
      expect(entry(owner.id).audiences).toEqual([]);
      expect(entry(dormantId).audiences).toEqual([]);

      expect(entry(dormantId).lastSeenAt).toBeNull();
      for (const id of [friendId, bob.id, alice.id, developer.id, owner.id]) {
        const seen = entry(id).lastSeenAt;
        expect(seen).toBeString();
        expect(Number.isNaN(Date.parse(seen ?? ""))).toBe(false);
      }

      const edit = (version: number, changes: Partial<typeof listPolicy>) =>
        json("PATCH", `/api/audiences/${audience.id}`, owner.cookie, {
          ...listPolicy,
          version,
          ...changes,
        });
      // Each address an invitation added bumped the version.
      const listedVersion = (await currentAudience()).version;
      expect(listedVersion).toBe(audience.version + 3);
      expect(
        (await edit(listedVersion, { mfa: "required", access: "open" })).status,
      ).toBe(200);
      expect((await edit(listedVersion, { access: "open" })).status).toBe(409);
      expect(await tenantAccess(db, secondTenantId, friendId)).toEqual({
        ok: false,
        reason: "mfa_required",
      });
      expect((await refresh(friendTokens.refresh_token ?? "")).ok).toBe(false);
      expect((await tenantAccess(db, secondTenantId, developer.id)).ok).toBe(
        true,
      );
      expect(
        (await edit(listedVersion + 1, { access: "open", mfa: "unenrolled" }))
          .status,
      ).toBe(200);
      expect((await tenantAccess(db, secondTenantId, developer.id)).ok).toBe(
        false,
      );
      expect((await tenantAccess(db, secondTenantId, alice.id)).ok).toBe(true);
      expect((await edit(listedVersion + 2, { emails: [] })).status).toBe(200);
      expect((await tenantAccess(db, secondTenantId, friendId)).ok).toBe(false);
      expect((await tenantAccess(db, tenant.id, friendId)).ok).toBe(false);

      // --- Self-registration cannot claim a tenant. ---------------------------
      const forged = await request("/api/auth/oauth2/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Forged",
          redirect_uris: ["http://localhost:4000/callback"],
          token_endpoint_auth_method: "none",
          metadata: { tenant: tenant.id },
        }),
      });
      expect(forged.status).toBe(400);
    },
    180_000,
  );
});
