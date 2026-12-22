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
  rmActivity,
  rmLocks,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core";
import {
  type ActivityEntry,
  activityEntrySchema,
  formatEtag,
  type PlatformCaller,
  type ProvisioningState,
  platformErrorResponseSchema,
  type Resource,
  type ResourceReference,
  type ResourceType,
  resourceReferenceSchema,
  resourceSchema,
} from "@repo/schemas/platform";
import { eq, type SQL, sql } from "drizzle-orm";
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
const CONSOLE_ORIGIN = "http://localhost:3002";
const UNTRUSTED_ORIGIN = "https://evil.example.com";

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

const resourcePageSchema = z.object({
  value: z.array(resourceSchema),
  nextCursor: z.string().nullable(),
});
const activityPageSchema = z.object({
  value: z.array(activityEntrySchema),
  nextCursor: z.string().nullable(),
});
const referenceListSchema = z.object({
  value: z.array(resourceReferenceSchema),
});

function uuid(block: string, n: number): string {
  return `c0de0000-${block}-4000-8000-${String(n).padStart(12, "0")}`;
}

/** A `timestamptz` literal, so sub-millisecond precision reaches the row. */
function at(iso: string): SQL<Date> {
  return sql<Date>`${iso}::timestamptz`;
}

const GROUPS = {
  alpha: uuid("0001", 1),
  bravo: uuid("0001", 2),
  charlie: uuid("0001", 3),
  ghost: uuid("0001", 4),
};

const ID = {
  alphaWeb: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web",
  alphaDomain:
    "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web/domains/alpha.example.com",
  alphaDeletedDomain:
    "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web/domains/www.alpha.example.com",
  alphaSettings:
    "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web/settings/appsettings",
  alphaDb:
    "/resourceGroups/alpha/providers/Deniz.Data/postgresDatabases/alpha-db",
  alphaRelay:
    "/resourceGroups/alpha/providers/Deniz.External/endpoints/alpha-relay",
  alphaOld:
    "/resourceGroups/alpha/providers/Deniz.External/endpoints/alpha-old",
  alphaMedia:
    "/resourceGroups/alpha/providers/Deniz.Storage/buckets/alpha-media",
  bravoRelay:
    "/resourceGroups/bravo/providers/Deniz.External/endpoints/bravo-relay",
  bravoCache:
    "/resourceGroups/bravo/providers/Deniz.Data/redisCaches/bravo-cache",
  bravoDb:
    "/resourceGroups/bravo/providers/Deniz.Data/postgresDatabases/bravo-db",
  charlieA:
    "/resourceGroups/charlie/providers/Deniz.External/endpoints/charlie-a",
  charlieB:
    "/resourceGroups/charlie/providers/Deniz.External/endpoints/charlie-b",
  charlieC:
    "/resourceGroups/charlie/providers/Deniz.External/endpoints/charlie-c",
  ghostRelay:
    "/resourceGroups/ghost/providers/Deniz.External/endpoints/ghost-relay",
} as const;

/** Row uuids. Where rows tie on time, uuid order and resource-id order agree. */
const ROW = {
  alphaWeb: uuid("0002", 10),
  alphaDomain: uuid("0002", 11),
  alphaDeletedDomain: uuid("0002", 12),
  alphaSettings: uuid("0002", 13),
  alphaDb: uuid("0002", 20),
  alphaRelay: uuid("0002", 30),
  alphaOld: uuid("0002", 40),
  alphaMedia: uuid("0002", 50),
  bravoDb: uuid("0002", 100),
  bravoCache: uuid("0002", 200),
  bravoRelay: uuid("0002", 300),
  charlieA: uuid("0002", 1001),
  charlieB: uuid("0002", 1002),
  charlieC: uuid("0002", 1003),
  ghostRelay: uuid("0002", 9000),
};

/**
 * Live top-level resources of live groups, newest `lastModifiedAt` first:
 * the bravo trio shares one instant exactly (ties go to the higher id), the
 * charlie trio shares one millisecond but not one microsecond.
 */
const ALL_TOP_LEVEL = [
  ID.alphaWeb,
  ID.alphaDb,
  ID.alphaRelay,
  ID.bravoRelay,
  ID.bravoCache,
  ID.bravoDb,
  ID.charlieC,
  ID.charlieB,
  ID.charlieA,
  ID.alphaMedia,
];

const SITE_PROPERTIES = {
  projectSlug: "alpha",
  repository: { owner: "denizlg24", name: "alpha", productionBranch: "main" },
  rootDirectory: null,
  framework: null,
  builder: "dockerfile",
  runtime: null,
  runtimeVersion: null,
  healthPath: "/",
  healthTimeoutMs: 90_000,
  memoryReservationMb: 256,
  memoryLimitMb: null,
  cpuLimit: 1,
  autoDeploy: true,
  previewDeploys: false,
  pausedAt: null,
};

const DOMAIN_PROPERTIES = {
  hostname: "alpha.example.com",
  mode: "zone_record",
  origin: "generated",
  isPrimary: true,
  redirectTo: null,
  status: "active",
};

function postgresProperties(database: string) {
  return { server: "shared", placement: "platform", database, username: null };
}

const ENDPOINT_PROPERTIES = { consumer: "relay", projectSlug: null };

interface SeedResource {
  id: string;
  groupId: string;
  type: ResourceType;
  name: string;
  parentId?: string;
  properties: Record<string, unknown>;
  tags?: Record<string, string>;
  provisioningState?: ProvisioningState;
  lastModifiedAt: string;
  deleted?: boolean;
}

const RESOURCES: SeedResource[] = [
  {
    id: ROW.alphaWeb,
    groupId: GROUPS.alpha,
    type: "Deniz.Web/sites",
    name: "alpha-web",
    properties: SITE_PROPERTIES,
    tags: { env: "prod", team: "core" },
    lastModifiedAt: "2026-01-01T00:00:10.000Z",
  },
  {
    id: ROW.alphaDomain,
    groupId: GROUPS.alpha,
    type: "Deniz.Web/sites/domains",
    name: "alpha.example.com",
    parentId: ROW.alphaWeb,
    properties: DOMAIN_PROPERTIES,
    lastModifiedAt: "2026-01-01T00:00:20.000Z",
  },
  {
    id: ROW.alphaDeletedDomain,
    groupId: GROUPS.alpha,
    type: "Deniz.Web/sites/domains",
    name: "www.alpha.example.com",
    parentId: ROW.alphaWeb,
    properties: { ...DOMAIN_PROPERTIES, hostname: "www.alpha.example.com" },
    lastModifiedAt: "2026-01-01T00:00:21.000Z",
    deleted: true,
  },
  {
    id: ROW.alphaSettings,
    groupId: GROUPS.alpha,
    type: "Deniz.Web/sites/settings",
    name: "appsettings",
    parentId: ROW.alphaWeb,
    properties: { values: {} },
    lastModifiedAt: "2026-01-01T00:00:05.000Z",
  },
  {
    id: ROW.alphaDb,
    groupId: GROUPS.alpha,
    type: "Deniz.Data/postgresDatabases",
    name: "alpha-db",
    properties: postgresProperties("proj_alpha"),
    tags: { env: "staging", conn: "a=b=c" },
    lastModifiedAt: "2026-01-01T00:00:09.000Z",
  },
  {
    id: ROW.alphaRelay,
    groupId: GROUPS.alpha,
    type: "Deniz.External/endpoints",
    name: "alpha-relay",
    properties: ENDPOINT_PROPERTIES,
    provisioningState: "Failed",
    lastModifiedAt: "2026-01-01T00:00:08.000Z",
  },
  {
    id: ROW.alphaOld,
    groupId: GROUPS.alpha,
    type: "Deniz.External/endpoints",
    name: "alpha-old",
    properties: ENDPOINT_PROPERTIES,
    tags: { env: "prod" },
    lastModifiedAt: "2026-01-01T00:00:30.000Z",
    deleted: true,
  },
  {
    id: ROW.alphaMedia,
    groupId: GROUPS.alpha,
    type: "Deniz.Storage/buckets",
    name: "alpha-media",
    properties: { bucket: "alpha-media" },
    lastModifiedAt: "2026-01-01T00:00:01.000Z",
  },
  {
    id: ROW.bravoRelay,
    groupId: GROUPS.bravo,
    type: "Deniz.External/endpoints",
    name: "bravo-relay",
    properties: ENDPOINT_PROPERTIES,
    tags: { env: "prod" },
    provisioningState: "Updating",
    lastModifiedAt: "2026-01-01T00:00:07.000Z",
  },
  {
    id: ROW.bravoCache,
    groupId: GROUPS.bravo,
    type: "Deniz.Data/redisCaches",
    name: "bravo-cache",
    properties: {
      server: "shared",
      placement: "platform",
      keyPrefix: "bravo:",
      username: null,
    },
    provisioningState: "Creating",
    lastModifiedAt: "2026-01-01T00:00:07.000Z",
  },
  {
    id: ROW.bravoDb,
    groupId: GROUPS.bravo,
    type: "Deniz.Data/postgresDatabases",
    name: "bravo-db",
    properties: postgresProperties("proj_bravo"),
    provisioningState: "Deleting",
    lastModifiedAt: "2026-01-01T00:00:07.000Z",
  },
  {
    id: ROW.charlieA,
    groupId: GROUPS.charlie,
    type: "Deniz.External/endpoints",
    name: "charlie-a",
    properties: ENDPOINT_PROPERTIES,
    tags: { team: "core" },
    lastModifiedAt: "2026-01-01T00:00:06.000100Z",
  },
  {
    id: ROW.charlieB,
    groupId: GROUPS.charlie,
    type: "Deniz.External/endpoints",
    name: "charlie-b",
    properties: ENDPOINT_PROPERTIES,
    lastModifiedAt: "2026-01-01T00:00:06.000200Z",
  },
  {
    id: ROW.charlieC,
    groupId: GROUPS.charlie,
    type: "Deniz.External/endpoints",
    name: "charlie-c",
    properties: ENDPOINT_PROPERTIES,
    lastModifiedAt: "2026-01-01T00:00:06.000300Z",
  },
  {
    id: ROW.ghostRelay,
    groupId: GROUPS.ghost,
    type: "Deniz.External/endpoints",
    name: "ghost-relay",
    properties: ENDPOINT_PROPERTIES,
    tags: { env: "prod" },
    lastModifiedAt: "2026-01-01T00:00:40.000Z",
  },
];

interface SeedActivity {
  id: string;
  ts: string;
  caller: PlatformCaller;
  action: string;
  resourceId: string | null;
  groupName: string | null;
  beforeEtag?: number;
  afterEtag?: number;
}

const SIBLING_SITE_ID =
  "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web2";
const CHARLIE_ENDPOINT_WRITE = "Deniz.External/endpoints/write";

const ACT = {
  a1: uuid("0003", 1),
  a2: uuid("0003", 2),
  a3: uuid("0003", 3),
  a4: uuid("0003", 4),
  a5: uuid("0003", 5),
  a6: uuid("0003", 6),
  a7: uuid("0003", 7),
  a8: uuid("0003", 8),
  a9: uuid("0003", 9),
  a10: uuid("0003", 10),
  a11: uuid("0003", 11),
  a12: uuid("0003", 12),
  a13: uuid("0003", 13),
};

const ACTIVITY: SeedActivity[] = [
  {
    id: ACT.a1,
    ts: "2026-02-01T00:00:01.000Z",
    caller: "portal",
    action: "Deniz.Web/sites/write",
    resourceId: ID.alphaWeb,
    groupName: "alpha",
    beforeEtag: 1,
    afterEtag: 2,
  },
  {
    id: ACT.a2,
    ts: "2026-02-01T00:00:02.000Z",
    caller: "cli",
    action: "Deniz.Web/sites/domains/write",
    resourceId: ID.alphaDomain,
    groupName: "alpha",
  },
  {
    id: ACT.a3,
    ts: "2026-02-01T00:00:03.000Z",
    caller: "terraform",
    action: "Deniz.Web/sites/settings/write",
    resourceId: ID.alphaSettings,
    groupName: "alpha",
  },
  {
    id: ACT.a4,
    ts: "2026-02-01T00:00:04.000Z",
    caller: "system",
    action: "Deniz.Web/sites/write",
    resourceId: SIBLING_SITE_ID,
    groupName: "alpha",
  },
  {
    id: ACT.a5,
    ts: "2026-02-01T00:00:05.000Z",
    caller: "mcp",
    action: "resourceGroups/write",
    resourceId: null,
    groupName: "bravo",
  },
  {
    id: ACT.a6,
    ts: "2026-02-01T00:00:06.000Z",
    caller: "agent",
    action: "platform/maintenance",
    resourceId: null,
    groupName: null,
  },
  {
    id: ACT.a7,
    ts: "2026-02-01T00:00:07.000Z",
    caller: "backfill",
    action: CHARLIE_ENDPOINT_WRITE,
    resourceId: ID.charlieA,
    groupName: "charlie",
  },
  {
    id: ACT.a8,
    ts: "2026-02-01T00:00:07.000Z",
    caller: "backfill",
    action: CHARLIE_ENDPOINT_WRITE,
    resourceId: ID.charlieB,
    groupName: "charlie",
  },
  {
    id: ACT.a9,
    ts: "2026-02-01T00:00:07.000Z",
    caller: "backfill",
    action: CHARLIE_ENDPOINT_WRITE,
    resourceId: ID.charlieC,
    groupName: "charlie",
  },
  {
    id: ACT.a10,
    ts: "2026-02-01T00:00:07.000500Z",
    caller: "backfill",
    action: CHARLIE_ENDPOINT_WRITE,
    resourceId: ID.charlieC,
    groupName: "charlie",
  },
  {
    id: ACT.a11,
    ts: "2026-02-01T00:00:00.000Z",
    caller: "portal",
    action: "Deniz.Data/postgresDatabases/write",
    resourceId: ID.bravoDb,
    groupName: "bravo",
  },
  {
    id: ACT.a12,
    ts: "2026-02-01T00:00:00.000750Z",
    caller: "agent",
    action: "platform/maintenance",
    resourceId: null,
    groupName: null,
  },
  {
    id: ACT.a13,
    ts: "2026-02-01T00:00:00.000250Z",
    caller: "agent",
    action: "platform/maintenance",
    resourceId: null,
    groupName: null,
  },
];

/**
 * Newest first; a7..a9 share one instant, a10 is later within that millisecond.
 * a12 and a13 fall in one millisecond with a12 later but holding the smaller id,
 * so a cursor that rounds to milliseconds or leans on id order skips or repeats.
 */
const ALL_ACTIVITY = [
  ACT.a10,
  ACT.a9,
  ACT.a8,
  ACT.a7,
  ACT.a6,
  ACT.a5,
  ACT.a4,
  ACT.a3,
  ACT.a2,
  ACT.a1,
  ACT.a12,
  ACT.a13,
  ACT.a11,
];

interface SeedReference {
  id: string;
  from: string;
  to: string;
  kind: "connection" | "setting";
  envPrefix: string;
  createdAt: string;
}

const REF = {
  r1: uuid("0004", 1),
  r2: uuid("0004", 2),
  r3: uuid("0004", 3),
  r4: uuid("0004", 4),
  r5: uuid("0004", 5),
  r6: uuid("0004", 6),
  r7: uuid("0004", 7),
  r8: uuid("0004", 8),
  r10: uuid("0004", 10),
};

const REFERENCES: SeedReference[] = [
  {
    id: REF.r1,
    from: ROW.alphaWeb,
    to: ROW.alphaDb,
    kind: "connection",
    envPrefix: "DATABASE",
    createdAt: "2026-03-01T00:00:01.000Z",
  },
  {
    id: REF.r2,
    from: ROW.alphaWeb,
    to: ROW.bravoCache,
    kind: "connection",
    envPrefix: "REDIS",
    createdAt: "2026-03-01T00:00:02.000Z",
  },
  {
    id: REF.r3,
    from: ROW.bravoRelay,
    to: ROW.alphaDb,
    kind: "connection",
    envPrefix: "ALPHA_DB",
    createdAt: "2026-03-01T00:00:03.000Z",
  },
  {
    id: REF.r4,
    from: ROW.alphaWeb,
    to: ROW.alphaOld,
    kind: "connection",
    envPrefix: "OLD",
    createdAt: "2026-03-01T00:00:04.000Z",
  },
  {
    id: REF.r5,
    from: ROW.bravoRelay,
    to: ROW.bravoDb,
    kind: "connection",
    envPrefix: "DATABASE",
    createdAt: "2026-03-01T00:00:00.000Z",
  },
  {
    id: REF.r6,
    from: ROW.alphaSettings,
    to: ROW.alphaMedia,
    kind: "setting",
    envPrefix: "",
    createdAt: "2026-03-01T00:00:05.000Z",
  },
  {
    id: REF.r7,
    from: ROW.alphaRelay,
    to: ROW.alphaDb,
    kind: "connection",
    envPrefix: "PRIMARY",
    createdAt: "2026-03-01T00:00:06.000Z",
  },
  {
    id: REF.r8,
    from: ROW.alphaRelay,
    to: ROW.bravoDb,
    kind: "connection",
    envPrefix: "BRAVO",
    createdAt: "2026-03-01T00:00:06.000Z",
  },
  {
    id: REF.r10,
    from: ROW.alphaOld,
    to: ROW.alphaDb,
    kind: "connection",
    envPrefix: "LEGACY",
    createdAt: "2026-03-01T00:00:08.000Z",
  },
];

function ids(items: readonly { id: string }[]): string[] {
  return items.map((item) => item.id);
}

describeDb("console reads under /platform/v1", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [CONSOLE_ORIGIN],
  });
  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [CONSOLE_ORIGIN],
    resourceManager: resourceManagerRoutes({ db, kms: null }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: "platform-console-preview-share-secret-32-b",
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
    code?: string,
  ): Promise<void> {
    expect(response.status).toBe(status);
    const body = platformErrorResponseSchema.parse(await response.json());
    if (code !== undefined) expect(body.error.code).toBe(code);
    expect(body.error.message.length).toBeGreaterThan(0);
  }

  async function resources(query = "") {
    const response = await get(`/resources${query}`);
    expect(response.status).toBe(200);
    return resourcePageSchema.parse(await response.json());
  }

  async function activity(query = "") {
    const response = await get(`/activity${query}`);
    expect(response.status).toBe(200);
    return activityPageSchema.parse(await response.json());
  }

  async function groupReferences(group: string): Promise<ResourceReference[]> {
    const response = await get(`/resourceGroups/${group}/references`);
    expect(response.status).toBe(200);
    return referenceListSchema.parse(await response.json()).value;
  }

  /** Follows nextCursor to the end; fails on a loop rather than hanging. */
  async function followPages<T extends { id: string }>(
    path: string,
    query: string,
    limit: number,
    schema: z.ZodType<{ value: T[]; nextCursor: string | null }>,
  ): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page += 1) {
      const params = new URLSearchParams(query);
      params.set("limit", String(limit));
      if (cursor !== null) params.set("cursor", cursor);
      const response = await get(`${path}?${params.toString()}`);
      expect(response.status).toBe(200);
      const body = schema.parse(await response.json());
      expect(body.value.length).toBeLessThanOrEqual(limit);
      seen.push(...ids(body.value));
      if (body.nextCursor === null) return seen;
      expect(body.value.length).toBe(limit);
      cursor = body.nextCursor;
    }
    throw new Error(`${path} never returned a null nextCursor`);
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = await seedUser("owner", "superuser");
    userCookie = await seedUser("member", "user");

    await db.insert(rmResourceGroups).values([
      {
        id: GROUPS.alpha,
        name: "alpha",
        createdBy: "portal",
        lastModifiedBy: "portal",
      },
      {
        id: GROUPS.bravo,
        name: "bravo",
        createdBy: "portal",
        lastModifiedBy: "portal",
      },
      {
        id: GROUPS.charlie,
        name: "charlie",
        createdBy: "portal",
        lastModifiedBy: "portal",
      },
      {
        id: GROUPS.ghost,
        name: "ghost",
        createdBy: "portal",
        lastModifiedBy: "portal",
        deletedAt: new Date("2026-01-02T00:00:00.000Z"),
      },
    ]);

    const parents = RESOURCES.filter((row) => row.parentId === undefined);
    const children = RESOURCES.filter((row) => row.parentId !== undefined);
    for (const row of [...parents, ...children]) {
      await db.insert(rmResources).values({
        id: row.id,
        groupId: row.groupId,
        type: row.type,
        name: row.name,
        parentId: row.parentId ?? null,
        properties: row.properties,
        tags: row.tags ?? {},
        provisioningState: row.provisioningState ?? "Succeeded",
        createdAt: new Date("2025-12-01T00:00:00.000Z"),
        createdBy: "portal",
        lastModifiedAt: at(row.lastModifiedAt),
        lastModifiedBy: "portal",
        deletedAt:
          row.deleted === true ? new Date("2026-01-03T00:00:00.000Z") : null,
      });
    }

    for (const row of ACTIVITY) {
      await db.insert(rmActivity).values({
        id: row.id,
        ts: at(row.ts),
        caller: row.caller,
        action: row.action,
        resourceId: row.resourceId,
        groupName: row.groupName,
        beforeEtag: row.beforeEtag ?? null,
        afterEtag: row.afterEtag ?? null,
      });
    }

    for (const row of REFERENCES) {
      await db.insert(rmReferences).values({
        id: row.id,
        fromResourceId: row.from,
        toResourceId: row.to,
        kind: row.kind,
        envPrefix: row.envPrefix,
        scope: "both",
        createdAt: at(row.createdAt),
      });
    }
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("access", () => {
    for (const path of [
      "/resources",
      "/activity",
      "/resourceGroups/alpha/references",
    ]) {
      test(`answers 401 to ${path} without a session`, async () => {
        expect((await get(path, null)).status).toBe(401);
      });

      test(`refuses ${path} to a non-superuser exactly like /api/forge`, async () => {
        const platform = await get(path, userCookie);
        const forge = await app.request(`${API}/api/forge/overview`, {
          headers: { cookie: userCookie },
        });
        expect(platform.status).toBeGreaterThanOrEqual(400);
        expect(platform.status).toBeLessThan(500);
        expect(platform.status).toBe(forge.status);
      });
    }
  });

  describe("GET /resources", () => {
    test("lists live top-level resources of live groups, newest write first", async () => {
      const page = await resources();
      expect(ids(page.value)).toEqual(ALL_TOP_LEVEL);
      expect(page.nextCursor).toBeNull();
    });

    test("excludes soft-deleted resources", async () => {
      const page = await resources();
      expect(ids(page.value)).not.toContain(ID.alphaOld);
    });

    test("excludes live resources of a soft-deleted group", async () => {
      const page = await resources();
      expect(ids(page.value)).not.toContain(ID.ghostRelay);
      const endpoints = await resources(
        `?type=${encodeURIComponent("Deniz.External/endpoints")}`,
      );
      expect(ids(endpoints.value)).not.toContain(ID.ghostRelay);
    });

    test("leaves child resources out when no type is given", async () => {
      const page = await resources();
      for (const child of [ID.alphaDomain, ID.alphaSettings]) {
        expect(ids(page.value)).not.toContain(child);
      }
    });

    test("returns resources with the envelope's group, name and type", async () => {
      const page = await resources();
      const site = page.value.find((resource) => resource.id === ID.alphaWeb);
      expect(site?.type).toBe("Deniz.Web/sites");
      expect(site?.name).toBe("alpha-web");
      expect(site?.group).toBe("alpha");
      expect(site?.tags).toEqual({ env: "prod", team: "core" });
      expect(site?.systemData.lastModifiedAt).toBeDefined();
      expect(Date.parse(site?.systemData.lastModifiedAt ?? "")).toBe(
        Date.parse("2026-01-01T00:00:10.000Z"),
      );
    });

    test("type naming a child type returns only that type, children included", async () => {
      const page = await resources(
        `?type=${encodeURIComponent("Deniz.Web/sites/domains")}`,
      );
      expect(ids(page.value)).toEqual([ID.alphaDomain]);
      expect(page.nextCursor).toBeNull();
    });

    test("type naming a top-level type returns only that type", async () => {
      const page = await resources(
        `?type=${encodeURIComponent("Deniz.External/endpoints")}`,
      );
      expect(ids(page.value)).toEqual([
        ID.alphaRelay,
        ID.bravoRelay,
        ID.charlieC,
        ID.charlieB,
        ID.charlieA,
      ]);
    });

    test("answers 400 for an unknown type", async () => {
      await expectError(
        await get(`/resources?type=${encodeURIComponent("Deniz.Web/apps")}`),
        400,
      );
    });

    test("filters by provisioningState", async () => {
      const failed = await resources("?provisioningState=Failed");
      expect(ids(failed.value)).toEqual([ID.alphaRelay]);
      const succeeded = await resources("?provisioningState=Succeeded");
      expect(ids(succeeded.value)).toEqual([
        ID.alphaWeb,
        ID.alphaDb,
        ID.charlieC,
        ID.charlieB,
        ID.charlieA,
        ID.alphaMedia,
      ]);
      expect(
        ids((await resources("?provisioningState=Creating")).value),
      ).toEqual([ID.bravoCache]);
      expect(
        ids((await resources("?provisioningState=Updating")).value),
      ).toEqual([ID.bravoRelay]);
      expect(
        ids((await resources("?provisioningState=Deleting")).value),
      ).toEqual([ID.bravoDb]);
    });

    test("answers 400 for an unknown provisioningState", async () => {
      await expectError(await get("/resources?provisioningState=Done"), 400);
    });

    test("tag=key matches every resource carrying the key", async () => {
      const page = await resources("?tag=env");
      expect(ids(page.value)).toEqual([ID.alphaWeb, ID.alphaDb, ID.bravoRelay]);
      expect(ids((await resources("?tag=team")).value)).toEqual([
        ID.alphaWeb,
        ID.charlieA,
      ]);
    });

    test("tag=key does not match a key it is only a prefix of", async () => {
      const page = await resources("?tag=en");
      expect(page).toEqual({ value: [], nextCursor: null });
    });

    test("tag=key=value matches the value exactly", async () => {
      expect(ids((await resources("?tag=env%3Dprod")).value)).toEqual([
        ID.alphaWeb,
        ID.bravoRelay,
      ]);
      expect(ids((await resources("?tag=env%3Dstaging")).value)).toEqual([
        ID.alphaDb,
      ]);
      expect((await resources("?tag=env%3Dpro")).value).toEqual([]);
    });

    test("tag splits on the first '=' so the value may contain '='", async () => {
      expect(ids((await resources("?tag=conn%3Da%3Db%3Dc")).value)).toEqual([
        ID.alphaDb,
      ]);
      expect((await resources("?tag=conn%3Da")).value).toEqual([]);
      expect((await resources("?tag=conn%3Da%3Db")).value).toEqual([]);
    });

    test("q is a case-insensitive substring of the name", async () => {
      expect(ids((await resources("?q=ALPHA")).value)).toEqual([
        ID.alphaWeb,
        ID.alphaDb,
        ID.alphaRelay,
        ID.alphaMedia,
      ]);
      expect(ids((await resources("?q=Relay")).value)).toEqual([
        ID.alphaRelay,
        ID.bravoRelay,
      ]);
      expect(ids((await resources("?q=a-d")).value)).toEqual([ID.alphaDb]);
    });

    test("q treats % literally", async () => {
      expect(await resources("?q=%25")).toEqual({
        value: [],
        nextCursor: null,
      });
      expect((await resources("?q=alpha%25db")).value).toEqual([]);
    });

    test("q treats _ literally", async () => {
      expect(await resources("?q=_")).toEqual({ value: [], nextCursor: null });
      expect((await resources("?q=alpha_db")).value).toEqual([]);
    });

    test("q applies to child names when type names a child type", async () => {
      const page = await resources(
        `?type=${encodeURIComponent("Deniz.Web/sites/domains")}&q=EXAMPLE`,
      );
      expect(ids(page.value)).toEqual([ID.alphaDomain]);
    });

    test("filters AND together", async () => {
      expect(
        ids(
          (
            await resources(
              `?type=${encodeURIComponent("Deniz.External/endpoints")}&provisioningState=Succeeded`,
            )
          ).value,
        ),
      ).toEqual([ID.charlieC, ID.charlieB, ID.charlieA]);
      expect(ids((await resources("?tag=env%3Dprod&q=bravo")).value)).toEqual([
        ID.bravoRelay,
      ]);
      expect(
        ids(
          (await resources("?tag=env&provisioningState=Succeeded&q=alpha"))
            .value,
        ),
      ).toEqual([ID.alphaWeb, ID.alphaDb]);
      expect(
        await resources(
          `?type=${encodeURIComponent("Deniz.Web/sites")}&tag=env%3Dstaging`,
        ),
      ).toEqual({ value: [], nextCursor: null });
    });

    test("an empty result is an empty page with a null cursor", async () => {
      expect(await resources("?q=nothing-matches-this")).toEqual({
        value: [],
        nextCursor: null,
      });
    });

    test("nextCursor is null when the page holds exactly the remaining rows", async () => {
      const page = await resources(`?limit=${ALL_TOP_LEVEL.length}`);
      expect(ids(page.value)).toEqual(ALL_TOP_LEVEL);
      expect(page.nextCursor).toBeNull();
    });

    test("nextCursor is set when one more row exists", async () => {
      const page = await resources(`?limit=${ALL_TOP_LEVEL.length - 1}`);
      expect(ids(page.value)).toEqual(ALL_TOP_LEVEL.slice(0, -1));
      expect(page.nextCursor).not.toBeNull();
      const rest = await resources(
        `?limit=${ALL_TOP_LEVEL.length - 1}&cursor=${encodeURIComponent(page.nextCursor ?? "")}`,
      );
      expect(ids(rest.value)).toEqual(ALL_TOP_LEVEL.slice(-1));
      expect(rest.nextCursor).toBeNull();
    });

    for (const limit of [1, 2, 3, 4]) {
      test(`following cursors at limit ${limit} yields the single-request order, ties included`, async () => {
        expect(
          await followPages("/resources", "", limit, resourcePageSchema),
        ).toEqual(ALL_TOP_LEVEL);
      });
    }

    test("following cursors keeps the filters", async () => {
      expect(
        await followPages(
          "/resources",
          `type=${"Deniz.External/endpoints"}`,
          1,
          resourcePageSchema,
        ),
      ).toEqual([
        ID.alphaRelay,
        ID.bravoRelay,
        ID.charlieC,
        ID.charlieB,
        ID.charlieA,
      ]);
    });

    test("answers 400 INVALID_CURSOR for a malformed cursor", async () => {
      await expectError(
        await get("/resources?cursor=not-a-cursor"),
        400,
        "INVALID_CURSOR",
      );
    });

    test("refuses limit 0 and limit 501", async () => {
      for (const limit of ["0", "501"]) {
        await expectError(await get(`/resources?limit=${limit}`), 400);
      }
    });

    test("accepts limit 500", async () => {
      expect(ids((await resources("?limit=500")).value)).toEqual(ALL_TOP_LEVEL);
    });

    describe("a later write holding a smaller id within one millisecond", () => {
      const ECHO_LATE =
        "/resourceGroups/charlie/providers/Deniz.External/endpoints/echo-late";
      const ECHO_EARLY =
        "/resourceGroups/charlie/providers/Deniz.External/endpoints/echo-early";

      /**
       * Both sit in the charlie trio's millisecond with ids below all three:
       * echo-late lands between charlie-b and charlie-c, echo-early before
       * charlie-a, so only full-precision time with id as the tiebreak orders
       * them.
       */
      const ECHO_ROWS = [
        {
          id: uuid("0002", 500),
          name: "echo-late",
          lastModifiedAt: "2026-01-01T00:00:06.000250Z",
        },
        {
          id: uuid("0002", 600),
          name: "echo-early",
          lastModifiedAt: "2026-01-01T00:00:06.000050Z",
        },
      ];

      const WITH_ECHO = [
        ID.alphaWeb,
        ID.alphaDb,
        ID.alphaRelay,
        ID.bravoRelay,
        ID.bravoCache,
        ID.bravoDb,
        ID.charlieC,
        ECHO_LATE,
        ID.charlieB,
        ID.charlieA,
        ECHO_EARLY,
        ID.alphaMedia,
      ];

      beforeAll(async () => {
        for (const row of ECHO_ROWS) {
          await db.insert(rmResources).values({
            id: row.id,
            groupId: GROUPS.charlie,
            type: "Deniz.External/endpoints",
            name: row.name,
            parentId: null,
            properties: ENDPOINT_PROPERTIES,
            tags: {},
            provisioningState: "Succeeded",
            createdAt: new Date("2025-12-01T00:00:00.000Z"),
            createdBy: "portal",
            lastModifiedAt: at(row.lastModifiedAt),
            lastModifiedBy: "portal",
            deletedAt: null,
          });
        }
      });

      afterAll(async () => {
        for (const row of ECHO_ROWS) {
          await db.delete(rmResources).where(eq(rmResources.id, row.id));
        }
      });

      test("a single request puts the later write first despite its smaller id", async () => {
        const page = await resources();
        expect(ids(page.value)).toEqual(WITH_ECHO);
        expect(page.nextCursor).toBeNull();
      });

      test("the pair alone reads later first", async () => {
        const page = await resources("?q=echo");
        expect(ids(page.value)).toEqual([ECHO_LATE, ECHO_EARLY]);
      });

      for (const limit of [1, 2, 3]) {
        test(`following cursors at limit ${limit} visits every resource once in the single-request order`, async () => {
          expect(
            await followPages("/resources", "", limit, resourcePageSchema),
          ).toEqual(WITH_ECHO);
        });
      }

      test("following cursors at limit 1 over the pair alone keeps later first", async () => {
        expect(
          await followPages("/resources", "q=echo", 1, resourcePageSchema),
        ).toEqual([ECHO_LATE, ECHO_EARLY]);
      });
    });
  });

  describe("GET /activity", () => {
    test("lists entries across every group newest first", async () => {
      const page = await activity();
      expect(ids(page.value)).toEqual(ALL_ACTIVITY);
      expect(page.nextCursor).toBeNull();
    });

    test("includes entries with a null group and a null resourceId", async () => {
      const page = await activity();
      const platformWide = page.value.find((entry) => entry.id === ACT.a6);
      expect(platformWide?.group).toBeNull();
      expect(platformWide?.resourceId).toBeNull();
      const groupScope = page.value.find((entry) => entry.id === ACT.a5);
      expect(groupScope?.group).toBe("bravo");
      expect(groupScope?.resourceId).toBeNull();
    });

    test("returns each entry's caller, action, resource and etags", async () => {
      const page = await activity();
      const entry: ActivityEntry | undefined = page.value.find(
        (item) => item.id === ACT.a1,
      );
      expect(entry?.caller).toBe("portal");
      expect(entry?.action).toBe("Deniz.Web/sites/write");
      expect(entry?.resourceId).toBe(ID.alphaWeb);
      expect(entry?.group).toBe("alpha");
      expect(entry?.beforeEtag).toBe(formatEtag(1));
      expect(entry?.afterEtag).toBe(formatEtag(2));
      expect(Date.parse(entry?.ts ?? "")).toBe(
        Date.parse("2026-02-01T00:00:01.000Z"),
      );
    });

    test("group narrows to that group", async () => {
      expect(ids((await activity("?group=alpha")).value)).toEqual([
        ACT.a4,
        ACT.a3,
        ACT.a2,
        ACT.a1,
      ]);
      expect(ids((await activity("?group=bravo")).value)).toEqual([
        ACT.a5,
        ACT.a11,
      ]);
    });

    test("an unknown group is an empty list, not a 404", async () => {
      expect(await activity("?group=zulu")).toEqual({
        value: [],
        nextCursor: null,
      });
    });

    test("caller narrows to that caller", async () => {
      expect(ids((await activity("?caller=backfill")).value)).toEqual([
        ACT.a10,
        ACT.a9,
        ACT.a8,
        ACT.a7,
      ]);
      expect(ids((await activity("?caller=portal")).value)).toEqual([
        ACT.a1,
        ACT.a11,
      ]);
    });

    test("answers 400 for an unknown caller", async () => {
      await expectError(await get("/activity?caller=nobody"), 400);
    });

    test("since is inclusive", async () => {
      expect(
        ids(
          (
            await activity(
              `?since=${encodeURIComponent("2026-02-01T00:00:04.000Z")}`,
            )
          ).value,
        ),
      ).toEqual([ACT.a10, ACT.a9, ACT.a8, ACT.a7, ACT.a6, ACT.a5, ACT.a4]);
      expect(
        ids(
          (
            await activity(
              `?since=${encodeURIComponent("2026-02-01T00:00:07.000Z")}`,
            )
          ).value,
        ),
      ).toEqual([ACT.a10, ACT.a9, ACT.a8, ACT.a7]);
    });

    test("since honours a non-UTC offset", async () => {
      expect(
        ids(
          (
            await activity(
              `?since=${encodeURIComponent("2026-02-01T01:00:04+01:00")}`,
            )
          ).value,
        ),
      ).toEqual([ACT.a10, ACT.a9, ACT.a8, ACT.a7, ACT.a6, ACT.a5, ACT.a4]);
    });

    test("answers 400 for a since that is not an ISO datetime", async () => {
      await expectError(await get("/activity?since=yesterday"), 400);
    });

    test("resourceId covers the resource and everything beneath it", async () => {
      expect(
        ids(
          (await activity(`?resourceId=${encodeURIComponent(ID.alphaWeb)}`))
            .value,
        ),
      ).toEqual([ACT.a3, ACT.a2, ACT.a1]);
    });

    test("resourceId does not match a sibling whose name it prefixes", async () => {
      const page = await activity(
        `?resourceId=${encodeURIComponent(ID.alphaWeb)}`,
      );
      expect(ids(page.value)).not.toContain(ACT.a4);
    });

    test("resourceId of a child covers only that child", async () => {
      expect(
        ids(
          (await activity(`?resourceId=${encodeURIComponent(ID.alphaDomain)}`))
            .value,
        ),
      ).toEqual([ACT.a2]);
    });

    test("filters AND together", async () => {
      expect(ids((await activity("?group=alpha&caller=cli")).value)).toEqual([
        ACT.a2,
      ]);
      expect(await activity("?group=bravo&caller=cli")).toEqual({
        value: [],
        nextCursor: null,
      });
      expect(
        ids(
          (
            await activity(
              `?caller=backfill&since=${encodeURIComponent("2026-02-01T00:00:07.000Z")}&resourceId=${encodeURIComponent(ID.charlieC)}`,
            )
          ).value,
        ),
      ).toEqual([ACT.a10, ACT.a9]);
    });

    test("nextCursor is null when the page holds exactly the remaining rows", async () => {
      const page = await activity(`?limit=${ALL_ACTIVITY.length}`);
      expect(ids(page.value)).toEqual(ALL_ACTIVITY);
      expect(page.nextCursor).toBeNull();
    });

    test("nextCursor is set when one more row exists", async () => {
      const page = await activity(`?limit=${ALL_ACTIVITY.length - 1}`);
      expect(page.value).toHaveLength(ALL_ACTIVITY.length - 1);
      expect(page.nextCursor).not.toBeNull();
    });

    for (const limit of [1, 2, 3, 4]) {
      test(`following cursors at limit ${limit} yields the single-request order with no skips in a shared millisecond`, async () => {
        expect(
          await followPages("/activity", "", limit, activityPageSchema),
        ).toEqual(ALL_ACTIVITY);
      });
    }

    test("following cursors keeps the filters", async () => {
      expect(
        await followPages("/activity", "group=charlie", 1, activityPageSchema),
      ).toEqual([ACT.a10, ACT.a9, ACT.a8, ACT.a7]);
    });

    test("following cursors one at a time orders a sub-millisecond pair by time, not id", async () => {
      expect(
        await followPages("/activity", "caller=agent", 1, activityPageSchema),
      ).toEqual([ACT.a6, ACT.a12, ACT.a13]);
    });

    test("a page ending on the later of a sub-millisecond pair resumes at the earlier", async () => {
      const boundary = ALL_ACTIVITY.indexOf(ACT.a12) + 1;
      const first = await activity(`?limit=${boundary}`);
      expect(ids(first.value)).toEqual(ALL_ACTIVITY.slice(0, boundary));
      expect(first.nextCursor).not.toBeNull();
      const rest = await activity(
        `?limit=${boundary}&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
      );
      expect(ids(rest.value)).toEqual([ACT.a13, ACT.a11]);
      expect(rest.nextCursor).toBeNull();
    });

    test("answers 400 for a malformed cursor", async () => {
      await expectError(await get("/activity?cursor=not-a-cursor"), 400);
    });

    test("refuses limit 0 and limit 501", async () => {
      for (const limit of ["0", "501"]) {
        await expectError(await get(`/activity?limit=${limit}`), 400);
      }
    });
  });

  describe("GET /resourceGroups/:group/references", () => {
    test("lists every edge touching a live resource of the group, by createdAt then id", async () => {
      expect(ids(await groupReferences("alpha"))).toEqual([
        REF.r1,
        REF.r2,
        REF.r3,
        REF.r6,
        REF.r7,
        REF.r8,
      ]);
      expect(ids(await groupReferences("bravo"))).toEqual([
        REF.r5,
        REF.r2,
        REF.r3,
        REF.r8,
      ]);
    });

    test("marks an edge crossGroup exactly when its ends sit in different groups", async () => {
      const edges = await groupReferences("alpha");
      expect(
        edges.map((edge) => ({ id: edge.id, crossGroup: edge.crossGroup })),
      ).toEqual([
        { id: REF.r1, crossGroup: false },
        { id: REF.r2, crossGroup: true },
        { id: REF.r3, crossGroup: true },
        { id: REF.r6, crossGroup: false },
        { id: REF.r7, crossGroup: false },
        { id: REF.r8, crossGroup: true },
      ]);
      const bravo = await groupReferences("bravo");
      expect(bravo.find((edge) => edge.id === REF.r5)?.crossGroup).toBe(false);
    });

    test("returns each edge's ends, kind and prefix as resource ids", async () => {
      const edges = await groupReferences("alpha");
      const crossing = edges.find((edge) => edge.id === REF.r2);
      expect(crossing?.from).toBe(ID.alphaWeb);
      expect(crossing?.to).toBe(ID.bravoCache);
      expect(crossing?.kind).toBe("connection");
      expect(crossing?.envPrefix).toBe("REDIS");
      expect(crossing?.scope).toBe("both");
      const setting = edges.find((edge) => edge.id === REF.r6);
      expect(setting?.from).toBe(ID.alphaSettings);
      expect(setting?.to).toBe(ID.alphaMedia);
      expect(setting?.kind).toBe("setting");
    });

    test("drops edges with a soft-deleted end, either way round", async () => {
      const edges = ids(await groupReferences("alpha"));
      expect(edges).not.toContain(REF.r4);
      expect(edges).not.toContain(REF.r10);
    });

    test("a group with no edges answers an empty list", async () => {
      const response = await get("/resourceGroups/charlie/references");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ value: [] });
    });

    test("answers 404 GROUP_NOT_FOUND for an unknown group", async () => {
      await expectError(
        await get("/resourceGroups/zulu/references"),
        404,
        "GROUP_NOT_FOUND",
      );
    });

    test("answers 404 GROUP_NOT_FOUND for a soft-deleted group", async () => {
      await expectError(
        await get("/resourceGroups/ghost/references"),
        404,
        "GROUP_NOT_FOUND",
      );
    });

    test("answers 400 for an invalid group name", async () => {
      await expectError(await get("/resourceGroups/Bad_Name/references"), 400);
    });

    /**
     * The per-resource route is served for top-level ids only (a child id
     * answers a bare 404), so the union runs over the group's top-level
     * resources; every seeded edge has at least one top-level end.
     */
    test("agrees with inbound plus outbound per-resource references over the group", async () => {
      const listing = await get("/resourceGroups/alpha/resources");
      expect(listing.status).toBe(200);
      const groupResources: Resource[] = resourcePageSchema.parse(
        await listing.json(),
      ).value;
      expect(ids(groupResources).sort()).toEqual(
        [ID.alphaWeb, ID.alphaDb, ID.alphaRelay, ID.alphaMedia].sort(),
      );

      const union = new Map<string, boolean>();
      for (const resource of groupResources) {
        const response = await get(`${resource.id}/references?direction=both`);
        expect(response.status).toBe(200);
        for (const edge of referenceListSchema.parse(await response.json())
          .value) {
          union.set(edge.id, edge.crossGroup);
        }
      }
      const grouped = await groupReferences("alpha");
      expect(ids(grouped).sort()).toEqual([...union.keys()].sort());
      for (const edge of grouped) {
        expect(edge.crossGroup).toBe(union.get(edge.id) ?? !edge.crossGroup);
      }
    });
  });

  describe("CORS on /platform/v1", () => {
    async function preflight(
      origin: string,
      path = "/resources",
      method = "GET",
    ): Promise<Response> {
      return await app.request(`${BASE}${path}`, {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": method,
          "Access-Control-Request-Headers":
            "if-match, if-none-match, x-platform-caller",
        },
      });
    }

    function headerList(response: Response, name: string): string[] {
      return (response.headers.get(name) ?? "")
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value.length > 0);
    }

    test("answers a trusted origin's preflight with 204 and credentials, without a session", async () => {
      const response = await preflight(CONSOLE_ORIGIN);
      expect(response.status).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
        CONSOLE_ORIGIN,
      );
      expect(response.headers.get("Access-Control-Allow-Credentials")).toBe(
        "true",
      );
    });

    test("allows If-Match, If-None-Match and X-Platform-Caller", async () => {
      const allowed = headerList(
        await preflight(CONSOLE_ORIGIN),
        "Access-Control-Allow-Headers",
      );
      for (const header of ["if-match", "if-none-match", "x-platform-caller"]) {
        expect(allowed).toContain(header);
      }
    });

    test("answers the preflight of a write to a nested resource path", async () => {
      const response = await preflight(CONSOLE_ORIGIN, ID.alphaWeb, "PUT");
      expect(response.status).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
        CONSOLE_ORIGIN,
      );
      expect(response.headers.get("Access-Control-Allow-Credentials")).toBe(
        "true",
      );
    });

    test("exposes ETag and Operation-Location to the trusted origin", async () => {
      const response = await app.request(`${BASE}${ID.alphaWeb}`, {
        headers: { cookie: superCookie, Origin: CONSOLE_ORIGIN },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
        CONSOLE_ORIGIN,
      );
      const exposed = headerList(response, "Access-Control-Expose-Headers");
      expect(exposed).toContain("etag");
      expect(exposed).toContain("operation-location");
    });

    test("gives an untrusted origin's preflight no allow-origin header", async () => {
      const response = await preflight(UNTRUSTED_ORIGIN);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    test("gives an untrusted origin's request no allow-origin header", async () => {
      const response = await app.request(`${BASE}/resources`, {
        headers: { cookie: superCookie, Origin: UNTRUSTED_ORIGIN },
      });
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });
  });

  describe("default page size", () => {
    test("GET /resources returns 100 rows and a cursor when no limit is given", async () => {
      await db.insert(rmResources).values(
        Array.from({ length: 95 }, (_, index) => ({
          groupId: GROUPS.charlie,
          type: "Deniz.External/endpoints",
          name: `bulk-${String(index).padStart(3, "0")}`,
          properties: ENDPOINT_PROPERTIES,
          createdBy: "portal" as const,
          lastModifiedAt: new Date("2025-06-01T00:00:00.000Z"),
          lastModifiedBy: "portal" as const,
        })),
      );
      const page = await resources();
      expect(page.value).toHaveLength(100);
      expect(page.nextCursor).not.toBeNull();
      const rest = await resources(
        `?cursor=${encodeURIComponent(page.nextCursor ?? "")}`,
      );
      expect(rest.value).toHaveLength(ALL_TOP_LEVEL.length + 95 - 100);
      expect(rest.nextCursor).toBeNull();
    });

    test("GET /activity returns 100 rows and a cursor when no limit is given", async () => {
      await db.insert(rmActivity).values(
        Array.from({ length: 95 }, (_, index) => ({
          ts: new Date(Date.parse("2025-06-01T00:00:00.000Z") + index),
          caller: "system" as const,
          action: "bulk/write",
          resourceId: null,
          groupName: "charlie",
        })),
      );
      const page = await activity();
      expect(page.value).toHaveLength(100);
      expect(page.nextCursor).not.toBeNull();
    });
  });
});
