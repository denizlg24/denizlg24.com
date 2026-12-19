import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core";
import {
  applyChangeSet,
  diffRegistry,
  type LegacySnapshot,
  planDesiredRegistry,
  readExistingRegistry,
} from "@repo/cloud-core/platform";
import {
  buildPlatformOpenApiDocument,
  groupsManifestSchema,
  platformErrorResponseSchema,
  resourceGroupSchema,
  resourceReferenceSchema,
  resourceSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth and registry tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;

const IDS = {
  project: "8b3e1d22-0000-4000-8000-000000000001",
  site: "8b3e1d22-0000-4000-8000-000000000011",
  domain: "8b3e1d22-0000-4000-8000-000000000021",
  db: "8b3e1d22-0000-4000-8000-000000000031",
};

const SITE_ID = "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web";
const DOMAIN_ID = `${SITE_ID}/domains/alpha.example.com`;
const DB_ID =
  "/resourceGroups/alpha/providers/Deniz.Data/postgresDatabases/alpha-db";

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

const groupPageSchema = z.object({
  value: z.array(resourceGroupSchema),
  nextCursor: z.string().nullable(),
});
const resourcePageSchema = z.object({
  value: z.array(resourceSchema),
  nextCursor: z.string().nullable(),
});

const SNAPSHOT: LegacySnapshot = {
  projects: [{ id: IDS.project, slug: "alpha" }],
  targets: [
    {
      id: IDS.site,
      projectId: IDS.project,
      name: "alpha-web",
      repoOwner: "denizlg24",
      repoName: "alpha",
      productionBranch: "main",
      rootDirectory: null,
      framework: null,
      builder: "dockerfile",
      runtime: null,
      runtimeVersion: null,
      healthPath: "/",
      healthTimeoutMs: 90_000,
      memoryReservationMb: 256,
      memoryLimitMb: null,
      cpuLimit: "1",
      autoDeploy: true,
      previewDeploys: false,
      pausedAt: null,
    },
  ],
  domains: [
    {
      id: IDS.domain,
      targetId: IDS.site,
      hostname: "alpha.example.com",
      mode: "zone_record",
      origin: "generated",
      isPrimary: true,
      redirectTo: null,
      status: "active",
    },
  ],
  resources: [
    {
      id: IDS.db,
      kind: "postgres",
      name: "alpha",
      namespaceId: null,
      dbName: "proj_alpha",
      username: "alpha_user",
      bucket: null,
      meiliApiKeyUid: null,
    },
  ],
  connections: [
    {
      resourceId: IDS.db,
      projectId: IDS.project,
      scopes: "both",
      environmentId: null,
      envPrefix: "DATABASE",
    },
  ],
  deploymentCount: 0,
};

function endpointGroup(name: string) {
  return {
    declared: [
      {
        type: "Deniz.External/endpoints",
        name: `${name}-relay`,
        properties: { consumer: "relay", projectSlug: null },
      },
    ],
  };
}

/** Insertion order deliberately not alphabetical. */
const MANIFEST = groupsManifestSchema.parse({
  version: 1,
  expected: {
    projects: 1,
    databaseOnlyProjects: 0,
    targets: 1,
    pausedTargets: 0,
    resources: 1,
    activeDomains: 1,
  },
  groups: {
    charlie: endpointGroup("charlie"),
    alpha: {
      sites: ["alpha-web"],
      resources: [{ kind: "postgres", name: "alpha", as: "alpha-db" }],
    },
    echo: endpointGroup("echo"),
    bravo: endpointGroup("bravo"),
    delta: endpointGroup("delta"),
  },
});

describeDb("Resource Manager routes under /platform/v1", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [],
  });
  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    resourceManager: resourceManagerRoutes({ db, kms: null }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: "platform-routes-preview-share-secret-32-bytes",
    }),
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

  async function get(
    path: string,
    cookie: string | null = superCookie,
  ): Promise<Response> {
    return await app.request(`${BASE}${path}`, {
      headers: cookie === null ? {} : { cookie },
    });
  }

  async function expectError(
    response: Response,
    status: number,
    code: string,
  ): Promise<void> {
    expect(response.status).toBe(status);
    const body = platformErrorResponseSchema.parse(await response.json());
    expect(body.error.code).toBe(code);
    expect(body.error.message.length).toBeGreaterThan(0);
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = await seedUser("owner", "superuser");
    userCookie = await seedUser("member", "user");

    const plan = planDesiredRegistry(SNAPSHOT, MANIFEST);
    if (plan.report.problems.length > 0) {
      throw new Error(
        `fixture plan has problems: ${plan.report.problems.join("; ")}`,
      );
    }
    const existing = await readExistingRegistry(db);
    await applyChangeSet(db, diffRegistry(plan.desired, existing), existing);
    await db.insert(rmResourceGroups).values({
      name: "aardvark",
      createdBy: "portal",
      lastModifiedBy: "portal",
      deletedAt: new Date(),
    });
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("access", () => {
    test("refuses an unauthenticated caller exactly like /api/forge", async () => {
      const platform = await get("/resourceGroups", null);
      const forge = await app.request(`${API}/api/forge/overview`);
      expect(platform.status).toBeGreaterThanOrEqual(400);
      expect(platform.status).toBeLessThan(500);
      expect(platform.status).toBe(forge.status);
      expect(await platform.json()).toEqual(await forge.json());
    });

    test("refuses a signed-in non-superuser exactly like /api/forge", async () => {
      const platform = await get("/resourceGroups", userCookie);
      const forge = await app.request(`${API}/api/forge/overview`, {
        headers: { cookie: userCookie },
      });
      expect(platform.status).toBeGreaterThanOrEqual(400);
      expect(platform.status).toBeLessThan(500);
      expect(platform.status).toBe(forge.status);
      expect(await platform.json()).toEqual(await forge.json());
    });

    test("admits a superuser", async () => {
      expect((await get("/resourceGroups")).status).toBe(200);
    });
  });

  describe("GET /resourceGroups", () => {
    test("lists live groups ordered by name, excluding soft-deleted ones", async () => {
      const response = await get("/resourceGroups");
      expect(response.status).toBe(200);
      const page = groupPageSchema.parse(await response.json());
      expect(page.value.map((group) => group.name)).toEqual([
        "alpha",
        "bravo",
        "charlie",
        "delta",
        "echo",
      ]);
      expect(page.nextCursor).toBeNull();
    });

    test("pages with limit and cursor until nextCursor is null", async () => {
      const first = groupPageSchema.parse(
        await (await get("/resourceGroups?limit=2")).json(),
      );
      expect(first.value.map((group) => group.name)).toEqual([
        "alpha",
        "bravo",
      ]);
      expect(first.nextCursor).not.toBeNull();

      const second = groupPageSchema.parse(
        await (
          await get(
            `/resourceGroups?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
          )
        ).json(),
      );
      expect(second.value.map((group) => group.name)).toEqual([
        "charlie",
        "delta",
      ]);
      expect(second.nextCursor).not.toBeNull();

      const third = groupPageSchema.parse(
        await (
          await get(
            `/resourceGroups?limit=2&cursor=${encodeURIComponent(second.nextCursor ?? "")}`,
          )
        ).json(),
      );
      expect(third.value.map((group) => group.name)).toEqual(["echo"]);
      expect(third.nextCursor).toBeNull();
    });

    test("accepts limit 1 and limit 500", async () => {
      const one = groupPageSchema.parse(
        await (await get("/resourceGroups?limit=1")).json(),
      );
      expect(one.value.map((group) => group.name)).toEqual(["alpha"]);
      expect((await get("/resourceGroups?limit=500")).status).toBe(200);
    });

    test("refuses limit 0 and limit 501 with a 400 error body", async () => {
      for (const limit of ["0", "501"]) {
        const response = await get(`/resourceGroups?limit=${limit}`);
        expect(response.status).toBe(400);
        platformErrorResponseSchema.parse(await response.json());
      }
    });
  });

  describe("GET /resourceGroups/:group", () => {
    test("returns the group with its id and etag", async () => {
      const response = await get("/resourceGroups/alpha");
      expect(response.status).toBe(200);
      const group = resourceGroupSchema.parse(await response.json());
      expect(group.name).toBe("alpha");
      expect(group.id).toBe("/resourceGroups/alpha");
    });

    test("answers 404 GROUP_NOT_FOUND for an unknown group", async () => {
      await expectError(
        await get("/resourceGroups/zulu"),
        404,
        "GROUP_NOT_FOUND",
      );
    });

    test("answers 404 GROUP_NOT_FOUND for a soft-deleted group", async () => {
      await expectError(
        await get("/resourceGroups/aardvark"),
        404,
        "GROUP_NOT_FOUND",
      );
    });
  });

  describe("GET /resourceGroups/:group/resources", () => {
    test("lists top-level resources only by default", async () => {
      const page = resourcePageSchema.parse(
        await (await get("/resourceGroups/alpha/resources")).json(),
      );
      expect(page.value.map((resource) => resource.id).sort()).toEqual(
        [DB_ID, SITE_ID].sort(),
      );
      expect(page.nextCursor).toBeNull();
    });

    test("includes child resources with children=true", async () => {
      const page = resourcePageSchema.parse(
        await (
          await get("/resourceGroups/alpha/resources?children=true")
        ).json(),
      );
      expect(page.value.map((resource) => resource.id).sort()).toEqual(
        [DB_ID, DOMAIN_ID, SITE_ID].sort(),
      );
    });

    test("pages resources with limit and cursor", async () => {
      const first = resourcePageSchema.parse(
        await (await get("/resourceGroups/alpha/resources?limit=1")).json(),
      );
      expect(first.value).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      const second = resourcePageSchema.parse(
        await (
          await get(
            `/resourceGroups/alpha/resources?limit=1&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
          )
        ).json(),
      );
      expect(second.value).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      expect(
        [...first.value, ...second.value].map((resource) => resource.id).sort(),
      ).toEqual([DB_ID, SITE_ID].sort());
    });

    test("answers 400 INVALID_CURSOR for a cursor it did not issue", async () => {
      await expectError(
        await get("/resourceGroups/alpha/resources?cursor=not-a-cursor"),
        400,
        "INVALID_CURSOR",
      );
    });
  });

  describe("GET a resource", () => {
    test("returns the resource with an ETag header equal to its etag", async () => {
      const response = await get(SITE_ID);
      expect(response.status).toBe(200);
      const resource = resourceSchema.parse(await response.json());
      expect(resource.id).toBe(SITE_ID);
      expect(resource.type).toBe("Deniz.Web/sites");
      expect(resource.name).toBe("alpha-web");
      expect(response.headers.get("etag")).toBe(resource.etag);
    });

    test("returns a child resource by its full path", async () => {
      const response = await get(DOMAIN_ID);
      expect(response.status).toBe(200);
      const resource = resourceSchema.parse(await response.json());
      expect(resource.id).toBe(DOMAIN_ID);
      expect(resource.type).toBe("Deniz.Web/sites/domains");
      expect(response.headers.get("etag")).toBe(resource.etag);
    });

    test("answers 400 INVALID_RESOURCE_ID for a malformed name", async () => {
      await expectError(
        await get("/resourceGroups/alpha/providers/Deniz.Web/sites/Bad_Name"),
        400,
        "INVALID_RESOURCE_ID",
      );
    });

    test("answers 400 INVALID_RESOURCE_ID for an unknown type", async () => {
      await expectError(
        await get("/resourceGroups/alpha/providers/Deniz.Web/apps/alpha-web"),
        400,
        "INVALID_RESOURCE_ID",
      );
    });

    test("answers 404 RESOURCE_NOT_FOUND for a well-formed id with no row", async () => {
      await expectError(
        await get("/resourceGroups/alpha/providers/Deniz.Web/sites/nope-web"),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });
  });

  describe("GET a resource's references", () => {
    async function references(path: string) {
      const response = await get(path);
      expect(response.status).toBe(200);
      return z
        .object({ value: z.array(resourceReferenceSchema) })
        .parse(await response.json()).value;
    }

    test("defaults to inbound: a database lists the site that consumes it", async () => {
      const edges = await references(`${DB_ID}/references`);
      expect(edges.map((edge) => ({ from: edge.from, to: edge.to }))).toEqual([
        { from: SITE_ID, to: DB_ID },
      ]);
    });

    test("answers [] when nothing references the resource inbound", async () => {
      expect(await references(`${SITE_ID}/references`)).toEqual([]);
    });

    test("direction=outbound lists what the resource consumes", async () => {
      const edges = await references(
        `${SITE_ID}/references?direction=outbound`,
      );
      expect(edges.map((edge) => ({ from: edge.from, to: edge.to }))).toEqual([
        { from: SITE_ID, to: DB_ID },
      ]);
      expect(
        await references(`${DB_ID}/references?direction=outbound`),
      ).toEqual([]);
    });

    test("direction=both lists edges either way", async () => {
      expect(
        await references(`${DB_ID}/references?direction=both`),
      ).toHaveLength(1);
      expect(
        await references(`${SITE_ID}/references?direction=both`),
      ).toHaveLength(1);
    });
  });

  describe("GET /openapi.json", () => {
    test("serves the platform OpenAPI document", async () => {
      const response = await get("/openapi.json");
      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      const parsed = z
        .object({
          openapi: z.literal("3.1.0"),
          paths: z.record(z.string(), z.unknown()),
        })
        .parse(body);
      expect(Object.keys(parsed.paths).sort()).toEqual(
        Object.keys(buildPlatformOpenApiDocument().paths).sort(),
      );
    });
  });

  describe("without a KMS root key", () => {
    test("vault routes answer 503 while the registry reads above still answer", async () => {
      expect((await get("/resourceGroups/alpha")).status).toBe(200);
      const response = await app.request(
        `${BASE}/resourceGroups/alpha/providers/Deniz.KeyVault/vaults/alpha-kv`,
        {
          method: "PUT",
          headers: { cookie: superCookie, "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      expect(response.status).toBe(503);
      platformErrorResponseSchema.parse(await response.json());
    });
  });

  describe("default page size", () => {
    test("returns 100 groups and a cursor when no limit is given", async () => {
      await db.insert(rmResourceGroups).values(
        Array.from({ length: 101 }, (_, index) => ({
          name: `zz-${String(index).padStart(3, "0")}`,
          createdBy: "portal" as const,
          lastModifiedBy: "portal" as const,
        })),
      );
      const page = groupPageSchema.parse(
        await (await get("/resourceGroups")).json(),
      );
      expect(page.value).toHaveLength(100);
      expect(page.nextCursor).not.toBeNull();
    });
  });
});
