import { createHash, randomBytes } from "node:crypto";
import { isLoopbackHost } from "@better-auth/core/utils/host";
import {
  isNativePrivateUseRedirectUri,
  RedirectUriSyntaxSchema,
} from "@better-auth/core/utils/redirect-uri";
import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  authOauthAccessToken,
  authOauthClient,
  authOauthClientResource,
  authOauthConsent,
  authOauthRefreshToken,
  authOauthResource,
} from "@repo/cloud-core/db/schema";
import {
  type CreateOAuthClientInput,
  createOAuthClientInputSchema,
  OAUTH_SERVICE_SCOPE,
  OAUTH_SUPERUSER_SCOPE,
  type OAuthClientKind,
  type OAuthClientList,
  type UpdateOAuthClientInput,
  updateOAuthClientInputSchema,
} from "@repo/schemas/cloud";
import { and, desc, eq, isNull, max, notInArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { CloudAuth } from "./better-auth";
import { parseClientMetadata, tenantOfClientMetadata } from "./tenancy";

export interface OAuthClientRouteOptions {
  auth: CloudAuth;
  db: Database;
}

export function clientKind(row: {
  userId: string | null;
  grantTypes: string[] | null;
  tokenEndpointAuthMethod: string | null;
}): OAuthClientKind {
  if (row.userId === null) return "dynamic";
  if (row.grantTypes?.includes("client_credentials")) return "service";
  return row.tokenEndpointAuthMethod === "none" ? "native" : "web";
}

/**
 * `tenantId: null` is the owner's first-party view; a tenant id narrows both
 * clients and resources to that tenant's. Neither view shows the other's.
 */
export async function listOAuthClients(
  db: Database,
  scope: { tenantId: string | null } = { tenantId: null },
): Promise<OAuthClientList> {
  const [allClients, links, grants, resources] = await Promise.all([
    db
      .select({
        clientId: authOauthClient.clientId,
        name: authOauthClient.name,
        userId: authOauthClient.userId,
        grantTypes: authOauthClient.grantTypes,
        tokenEndpointAuthMethod: authOauthClient.tokenEndpointAuthMethod,
        redirectUris: authOauthClient.redirectUris,
        disabled: authOauthClient.disabled,
        createdAt: authOauthClient.createdAt,
        metadata: authOauthClient.metadata,
      })
      .from(authOauthClient)
      .orderBy(desc(authOauthClient.createdAt)),
    db
      .select({
        clientId: authOauthClientResource.clientId,
        resourceId: authOauthClientResource.resourceId,
      })
      .from(authOauthClientResource),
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
      .groupBy(authOauthRefreshToken.clientId),
    db
      .select({
        identifier: authOauthResource.identifier,
        name: authOauthResource.name,
      })
      .from(authOauthResource)
      .where(
        and(
          eq(authOauthResource.disabled, false),
          scope.tenantId === null
            ? isNull(authOauthResource.tenantId)
            : eq(authOauthResource.tenantId, scope.tenantId),
        ),
      ),
  ]);
  const clients = allClients.filter(
    (row) =>
      (row.userId === null
        ? null
        : tenantOfClientMetadata(parseClientMetadata(row.metadata))) ===
      scope.tenantId,
  );
  const resourcesByClient = new Map<string, string[]>();
  for (const link of links) {
    const list = resourcesByClient.get(link.clientId) ?? [];
    list.push(link.resourceId);
    resourcesByClient.set(link.clientId, list);
  }
  const grantsByClient = new Map(grants.map((row) => [row.clientId, row]));
  return {
    clients: clients.map((row) => {
      const grant = grantsByClient.get(row.clientId);
      return {
        clientId: row.clientId,
        name: row.name,
        kind: clientKind(row),
        redirectUris: row.redirectUris,
        resources: resourcesByClient.get(row.clientId) ?? [],
        disabled: row.disabled === true,
        activeGrants: grant?.active ?? 0,
        lastIssuedAt: grant?.lastIssuedAt?.toISOString() ?? null,
        createdAt: row.createdAt?.toISOString() ?? null,
      };
    }),
    resources,
  };
}

/**
 * Registration links every client to the server's default resource (MCP), so
 * a first-party client is reset to exactly what it asked for — a web client
 * able to request MCP tokens is a capability nobody chose.
 */
/** Resource identifiers a client in this scope may be bound to. */
export async function assignableResources(
  db: Database,
  tenantId: string | null,
): Promise<Set<string>> {
  const rows = await db
    .select({ identifier: authOauthResource.identifier })
    .from(authOauthResource)
    .where(
      and(
        eq(authOauthResource.disabled, false),
        tenantId === null
          ? isNull(authOauthResource.tenantId)
          : eq(authOauthResource.tenantId, tenantId),
      ),
    );
  return new Set(rows.map((row) => row.identifier));
}

export async function setClientResources(
  db: Pick<Database, "transaction">,
  clientId: string,
  resources: readonly string[],
) {
  await db.transaction(async (tx) => {
    await tx
      .delete(authOauthClientResource)
      .where(
        and(
          eq(authOauthClientResource.clientId, clientId),
          notInArray(authOauthClientResource.resourceId, [...resources]),
        ),
      );
    await tx
      .insert(authOauthClientResource)
      .values(
        resources.map((resourceId) => ({
          id: crypto.randomUUID(),
          clientId,
          resourceId,
          createdAt: new Date(),
        })),
      )
      .onConflictDoNothing();
  });
}

export type ClientUpdateResult =
  | { ok: true }
  | { ok: false; status: 400 | 404; message: string };

const EXACT_LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The plugin's registration-time redirect rules, built from its own
 * primitives: a direct update bypasses registration, and these must not drift.
 */
function redirectUriRefusal(
  uri: string,
  applicationType: "web" | "native",
): string | null {
  if (!RedirectUriSyntaxSchema.safeParse(uri).success) {
    return `Invalid redirect URI: ${uri}`;
  }
  const url = new URL(uri);
  if (url.username || url.password) {
    return `Redirect URI must not include credentials: ${uri}`;
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol === "https:") {
    return loopback ? `Loopback redirect URIs must use http: ${uri}` : null;
  }
  if (applicationType === "web") {
    return `Web clients require https redirect URIs: ${uri}`;
  }
  if (url.protocol === "http:") {
    return EXACT_LOOPBACK_HOSTS.has(url.hostname)
      ? null
      : `Native clients may use http only on localhost, 127.0.0.1 or [::1]: ${uri}`;
  }
  return isNativePrivateUseRedirectUri(url)
    ? null
    : `Native redirect URI scheme is not allowed: ${uri}`;
}

/**
 * The shared body of both PATCH routes. `tenantId` scopes which resources the
 * client may be bound to; the caller has already decided the client is
 * addressable in that scope.
 */
export async function updateOAuthClient(
  db: Database,
  clientId: string,
  tenantId: string | null,
  input: UpdateOAuthClientInput,
): Promise<ClientUpdateResult> {
  const [client] = await db
    .select({
      userId: authOauthClient.userId,
      grantTypes: authOauthClient.grantTypes,
      tokenEndpointAuthMethod: authOauthClient.tokenEndpointAuthMethod,
      applicationType: authOauthClient.applicationType,
    })
    .from(authOauthClient)
    .where(eq(authOauthClient.clientId, clientId));
  if (!client) return { ok: false, status: 404, message: "Client not found" };
  const { name, redirectUris, resources, disabled } = input;
  const kind = clientKind(client);
  if (kind === "dynamic" && (name || redirectUris || resources)) {
    return {
      ok: false,
      status: 400,
      message: "A dynamically registered client can only be disabled",
    };
  }
  if (redirectUris) {
    if (kind !== "web" && kind !== "native") {
      return {
        ok: false,
        status: 400,
        message: "Only web and native clients have redirect URIs",
      };
    }
    const applicationType =
      client.applicationType === "native" || kind === "native"
        ? "native"
        : "web";
    for (const uri of redirectUris) {
      const refusal = redirectUriRefusal(uri, applicationType);
      if (refusal) return { ok: false, status: 400, message: refusal };
    }
  }
  if (resources) {
    const allowed = await assignableResources(db, tenantId);
    const unknown = resources.find((resource) => !allowed.has(resource));
    if (unknown) {
      return {
        ok: false,
        status: 400,
        message: `Unknown resource: ${unknown}`,
      };
    }
  }
  await db.transaction(async (tx) => {
    await tx
      .update(authOauthClient)
      .set({
        ...(name !== undefined && { name }),
        ...(redirectUris !== undefined && { redirectUris }),
        ...(disabled !== undefined && { disabled }),
        updatedAt: new Date(),
      })
      .where(eq(authOauthClient.clientId, clientId));
    if (disabled) {
      await tx
        .update(authOauthRefreshToken)
        .set({ revoked: new Date() })
        .where(
          and(
            eq(authOauthRefreshToken.clientId, clientId),
            isNull(authOauthRefreshToken.revoked),
          ),
        );
    }
    if (resources) await setClientResources(tx, clientId, resources);
  });
  return { ok: true };
}

export async function readOAuthClientSummary(
  db: Database,
  clientId: string,
  tenantId: string | null,
) {
  const list = await listOAuthClients(db, { tenantId });
  return list.clients.find((client) => client.clientId === clientId) ?? null;
}

/**
 * Not the plugin's rotate endpoint: that one refuses anyone but the client's
 * creator, which locks out the owner and every other admin of a tenant's app.
 * The stored form is the plugin's own default — SHA-256, unpadded base64url.
 */
export async function rotateClientSecretDirect(
  db: Database,
  clientId: string,
): Promise<{ clientId: string; clientSecret: string } | "public" | null> {
  const [client] = await db
    .select({
      clientSecret: authOauthClient.clientSecret,
      tokenEndpointAuthMethod: authOauthClient.tokenEndpointAuthMethod,
    })
    .from(authOauthClient)
    .where(eq(authOauthClient.clientId, clientId));
  if (!client) return null;
  if (client.tokenEndpointAuthMethod === "none" || !client.clientSecret) {
    return "public";
  }
  const clientSecret = randomBytes(24).toString("base64url");
  await db
    .update(authOauthClient)
    .set({
      clientSecret: createHash("sha256")
        .update(clientSecret)
        .digest("base64url"),
      updatedAt: new Date(),
    })
    .where(eq(authOauthClient.clientId, clientId));
  return { clientId, clientSecret };
}

export function registrationBody(
  input: CreateOAuthClientInput,
  ownerId: string,
  tenantId: string | null = null,
) {
  const metadata = tenantId
    ? { owner: ownerId, tenant: tenantId }
    : { owner: ownerId };
  if (input.kind === "service" && tenantId) {
    // A tenant's service acts as the tenant, never as a person: no
    // superuser scope, and the claims hook stamps only `tenant`.
    return {
      client_name: input.name,
      grant_types: ["client_credentials"],
      token_endpoint_auth_method: "client_secret_basic",
      scope: OAUTH_SERVICE_SCOPE,
      client_credentials_scopes: [OAUTH_SERVICE_SCOPE],
      metadata,
    };
  }
  if (input.kind === "service") {
    return {
      client_name: input.name,
      grant_types: ["client_credentials"],
      token_endpoint_auth_method: "client_secret_basic",
      scope: OAUTH_SUPERUSER_SCOPE,
      client_credentials_scopes: [OAUTH_SUPERUSER_SCOPE],
      metadata,
    };
  }
  const loopbackOnly = input.redirectUris.some(
    (uri) => new URL(uri).protocol === "http:",
  );
  const native = input.kind === "native" || loopbackOnly;
  return {
    client_name: input.name,
    redirect_uris: input.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code" as const],
    // A native client is public: the plugin issues no secret and requires
    // PKCE, so the binary that ships it holds nothing worth extracting.
    token_endpoint_auth_method:
      input.kind === "native" ? "none" : "client_secret_basic",
    application_type: native ? ("native" as const) : ("web" as const),
    scope: "openid profile email offline_access",
    // The owner's own apps skip consent; someone else's app always asks.
    skip_consent: tenantId === null,
    require_pkce: true,
    metadata,
  };
}

function badRequest(message: string) {
  return { error: { code: "INVALID_INPUT", message } } as const;
}

export function oauthClientRoutes(options: OAuthClientRouteOptions) {
  const app = new Hono<{ Variables: AuthVariables }>();

  // Minting and rotating credentials takes a person at a browser. A token the
  // authorization server issued is superuser-equivalent everywhere else, but
  // letting it create more clients would make one leaked secret unbounded.
  app.use("*", async (context, next) => {
    if (context.get("sessionId")?.startsWith("oauth:")) {
      return context.json(
        {
          error: {
            code: "SESSION_REQUIRED",
            message: "A human session is required",
          },
        },
        403,
      );
    }
    return next();
  });

  app.get("/clients", async (context) =>
    context.json({ data: await listOAuthClients(options.db) }),
  );

  app.post("/clients", async (context) => {
    const parsed = createOAuthClientInputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(badRequest("Invalid client"), 400);
    }
    const configured = await assignableResources(options.db, null);
    if (!parsed.data.resources.every((resource) => configured.has(resource))) {
      return context.json(badRequest("Unknown resource"), 400);
    }
    const created = await options.auth.api.adminCreateOAuthClient({
      headers: context.req.raw.headers,
      body: registrationBody(parsed.data, context.get("user").id),
    });
    if (parsed.data.kind !== "native" && !created.client_secret) {
      throw new Error("Confidential client was created without a secret");
    }
    await setClientResources(
      options.db,
      created.client_id,
      parsed.data.resources,
    );
    return context.json(
      {
        data: {
          clientId: created.client_id,
          clientSecret: created.client_secret ?? null,
        },
      },
      201,
    );
  });

  app.post("/clients/:clientId/rotate-secret", async (context) => {
    const rotated = await options.auth.api.rotateClientSecret({
      headers: context.req.raw.headers,
      body: { client_id: context.req.param("clientId") },
    });
    if (!rotated.client_secret) {
      throw new Error("Rotation returned no secret");
    }
    return context.json({
      data: {
        clientId: rotated.client_id,
        clientSecret: rotated.client_secret,
      },
    });
  });

  // Direct rather than through the plugin: its update endpoint only lets an
  // owner touch a client, and a dynamically registered MCP client has none —
  // which would leave exactly the clients most worth cutting off uncuttable.
  async function firstPartyClient(clientId: string) {
    const [row] = await options.db
      .select({
        userId: authOauthClient.userId,
        grantTypes: authOauthClient.grantTypes,
        tokenEndpointAuthMethod: authOauthClient.tokenEndpointAuthMethod,
        metadata: authOauthClient.metadata,
      })
      .from(authOauthClient)
      .where(eq(authOauthClient.clientId, clientId));
    if (!row) return null;
    const tenant =
      row.userId === null
        ? null
        : tenantOfClientMetadata(parseClientMetadata(row.metadata));
    return tenant === null ? row : null;
  }

  const notFound = () =>
    ({ error: { code: "NOT_FOUND", message: "Client not found" } }) as const;

  app.patch("/clients/:clientId", async (context) => {
    const parsed = updateOAuthClientInputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return context.json(badRequest("Invalid update"), 400);
    }
    const clientId = context.req.param("clientId");
    if (!(await firstPartyClient(clientId))) {
      return context.json(notFound(), 404);
    }
    const result = await updateOAuthClient(
      options.db,
      clientId,
      null,
      parsed.data,
    );
    if (!result.ok) {
      return context.json(
        result.status === 404 ? notFound() : badRequest(result.message),
        result.status,
      );
    }
    const summary = await readOAuthClientSummary(options.db, clientId, null);
    if (!summary) return context.json(notFound(), 404);
    return context.json({ data: summary });
  });

  app.delete("/clients/:clientId", async (context) => {
    const clientId = context.req.param("clientId");
    if (!(await firstPartyClient(clientId))) {
      return context.json(notFound(), 404);
    }
    await options.db.transaction(async (tx) => {
      await tx
        .update(authOauthRefreshToken)
        .set({ revoked: new Date() })
        .where(
          and(
            eq(authOauthRefreshToken.clientId, clientId),
            isNull(authOauthRefreshToken.revoked),
          ),
        );
      await tx
        .delete(authOauthAccessToken)
        .where(eq(authOauthAccessToken.clientId, clientId));
      await tx
        .delete(authOauthConsent)
        .where(eq(authOauthConsent.clientId, clientId));
      await tx
        .delete(authOauthClientResource)
        .where(eq(authOauthClientResource.clientId, clientId));
      await tx
        .delete(authOauthClient)
        .where(eq(authOauthClient.clientId, clientId));
    });
    return context.json({ data: { clientId, deleted: true } });
  });

  return app;
}
