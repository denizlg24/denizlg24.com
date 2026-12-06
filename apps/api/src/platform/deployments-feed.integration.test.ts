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
} from "@repo/cloud-core";
import {
  deployments,
  deployTargets,
  projects,
  rmActivity,
  rmLocks,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core/db/schema";
import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import {
  type DeploymentFeedItem,
  deploymentFeedItemSchema,
  platformErrorResponseSchema,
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
 * the auth, registry, project and deploy tables are truncated. Deploy rows
 * are seeded straight into the legacy tables, and sites point at their
 * targets through `backing_type = 'deploy_target'`.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const CONSOLE_ORIGIN = "http://localhost:3002";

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

const feedPageSchema = z.object({
  value: z.array(deploymentFeedItemSchema),
  nextCursor: z.string().nullable(),
});
type FeedPage = z.infer<typeof feedPageSchema>;

function uuid(block: string, n: number): string {
  return `d0de0000-${block}-4000-8000-${String(n).padStart(12, "0")}`;
}

function at(iso: string): SQL<Date> {
  return sql<Date>`${iso}::timestamptz`;
}

const GROUPS = {
  alpha: uuid("0001", 1),
  bravo: uuid("0001", 2),
};

const PROJECT = uuid("0006", 1);

const TARGET = {
  alphaWeb: uuid("0007", 1),
  alphaApi: uuid("0007", 2),
  bravoWeb: uuid("0007", 3),
  alphaOld: uuid("0007", 4),
  orphan: uuid("0007", 5),
};

const SITE_ROW = {
  alphaWeb: uuid("0002", 1),
  alphaApi: uuid("0002", 2),
  bravoWeb: uuid("0002", 3),
  alphaOld: uuid("0002", 4),
};

const SITE_ID = {
  alphaWeb: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web",
  alphaApi: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-api",
  bravoWeb: "/resourceGroups/bravo/providers/Deniz.Web/sites/alpha-web",
};

const SITE_PROPERTIES = {
  projectSlug: "feed",
  repository: { owner: "denizlg24", name: "feed", productionBranch: "main" },
  rootDirectory: null,
  framework: null,
  builder: "auto",
  runtime: null,
  runtimeVersion: null,
  healthPath: "/",
  memoryReservationMb: 256,
  memoryLimitMb: null,
  cpuLimit: 1,
  autoDeploy: true,
  previewDeploys: true,
  pausedAt: null,
};

const DEP = {
  d1: uuid("0005", 1),
  d2: uuid("0005", 2),
  d3: uuid("0005", 3),
  d4: uuid("0005", 4),
  d5: uuid("0005", 5),
  d6: uuid("0005", 6),
  d7: uuid("0005", 7),
  d8: uuid("0005", 8),
  d9: uuid("0005", 9),
  d10: uuid("0005", 10),
  d11: uuid("0005", 11),
};

interface SeedDeployment {
  id: string;
  targetId: string;
  kind: DeploymentKind;
  status: DeploymentStatus;
  gitRef: string;
  gitSha: string;
  gitMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  readyAt: string | null;
  buildDurationMs: number | null;
}

function seed(
  id: string,
  targetId: string,
  status: DeploymentStatus,
  createdAt: string,
  extra: Partial<SeedDeployment> = {},
): SeedDeployment {
  return {
    id,
    targetId,
    kind: "production",
    status,
    gitRef: "refs/heads/main",
    gitSha: id.replaceAll("-", "").slice(0, 32).padEnd(40, "0"),
    gitMessage: null,
    createdAt,
    startedAt: null,
    readyAt: null,
    buildDurationMs: null,
    ...extra,
  };
}

const DEPLOYMENTS: SeedDeployment[] = [
  seed(DEP.d1, TARGET.alphaWeb, "ready", "2026-04-01T00:00:01.000Z", {
    gitMessage: "first release",
    startedAt: "2026-04-01T00:00:02.000Z",
    readyAt: "2026-04-01T00:01:02.000Z",
    buildDurationMs: 60_000,
  }),
  seed(DEP.d2, TARGET.alphaWeb, "failed", "2026-04-01T00:00:03.000Z", {
    kind: "preview",
    gitRef: "refs/pull/4/head",
  }),
  seed(DEP.d3, TARGET.alphaApi, "building", "2026-04-01T00:00:05.000Z", {
    startedAt: "2026-04-01T00:00:05.500Z",
  }),
  seed(DEP.d4, TARGET.bravoWeb, "ready", "2026-04-01T00:00:04.000Z"),
  seed(DEP.d5, TARGET.alphaOld, "ready", "2026-04-01T00:00:06.000Z"),
  seed(DEP.d6, TARGET.orphan, "ready", "2026-04-01T00:00:07.000Z"),
  seed(DEP.d7, TARGET.alphaApi, "queued", "2026-04-01T00:00:02.000100Z"),
  seed(DEP.d8, TARGET.alphaWeb, "queued", "2026-04-01T00:00:02.000300Z"),
  seed(DEP.d9, TARGET.bravoWeb, "failed", "2026-04-01T00:00:02.000200Z"),
  seed(DEP.d10, TARGET.alphaWeb, "cancelled", "2026-04-01T00:00:00.000Z"),
  seed(DEP.d11, TARGET.alphaApi, "superseded", "2026-04-01T00:00:00.000Z"),
];

/**
 * Live sites' runs, newest first. d7..d9 share a millisecond but not a
 * microsecond; d10 and d11 share an instant exactly, so only their pair is
 * fixed, not their order. d5 (soft-deleted site) and d6 (no site) never show.
 */
const ORDERED_HEAD = [DEP.d3, DEP.d4, DEP.d2, DEP.d8, DEP.d9, DEP.d7, DEP.d1];
const TIED_TAIL = [DEP.d10, DEP.d11];
const ALL_LIVE = [...ORDERED_HEAD, ...TIED_TAIL];

function ids(items: readonly { id: string }[]): string[] {
  return items.map((item) => item.id);
}

function expectNewestFirst(items: readonly DeploymentFeedItem[]): void {
  for (let index = 1; index < items.length; index += 1) {
    const previous = items[index - 1];
    const current = items[index];
    if (previous === undefined || current === undefined) continue;
    expect(Date.parse(previous.createdAt)).toBeGreaterThanOrEqual(
      Date.parse(current.createdAt),
    );
  }
}

describeDb("GET /platform/v1/deployments", () => {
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
  ): Promise<{ id: string; cookie: string }> {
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
    return { id, cookie: cookieHeader(signIn.headers) };
  }

  async function get(
    path: string,
    cookie: string | null = superCookie,
  ): Promise<Response> {
    return await app.request(`${BASE}${path}`, {
      headers: cookie === null ? {} : { cookie },
    });
  }

  async function feed(query = ""): Promise<FeedPage> {
    const response = await get(`/deployments${query}`);
    const text = await response.text();
    expect(`${response.status} ${text.slice(0, 300)}`).toStartWith("200 ");
    return feedPageSchema.parse(JSON.parse(text));
  }

  async function expectError(response: Response, status: number) {
    expect(response.status).toBe(status);
    const body = platformErrorResponseSchema.parse(await response.json());
    expect(body.error.message.length).toBeGreaterThan(0);
  }

  async function followPages(query: string, limit: number): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page += 1) {
      const params = new URLSearchParams(query);
      params.set("limit", String(limit));
      if (cursor !== null) params.set("cursor", cursor);
      const body = await feed(`?${params.toString()}`);
      expect(body.value.length).toBeLessThanOrEqual(limit);
      seen.push(...ids(body.value));
      if (body.nextCursor === null) return seen;
      expect(body.value.length).toBe(limit);
      cursor = body.nextCursor;
    }
    throw new Error("/deployments never returned a null nextCursor");
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    const owner = await seedUser("owner", "superuser");
    superCookie = owner.cookie;
    userCookie = (await seedUser("member", "user")).cookie;

    await db.insert(projects).values({
      id: PROJECT,
      name: "Feed",
      slug: "feed",
      ownerId: owner.id,
    });

    const targets = [
      { id: TARGET.alphaWeb, name: "alpha-web" },
      { id: TARGET.alphaApi, name: "alpha-api" },
      { id: TARGET.bravoWeb, name: "bravo-web" },
      { id: TARGET.alphaOld, name: "alpha-old" },
      { id: TARGET.orphan, name: "orphan" },
    ];
    for (const target of targets) {
      await db.insert(deployTargets).values({
        id: target.id,
        projectId: PROJECT,
        name: target.name,
        repoOwner: "denizlg24",
        repoName: "feed",
      });
    }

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
    ]);

    const sites = [
      {
        id: SITE_ROW.alphaWeb,
        groupId: GROUPS.alpha,
        name: "alpha-web",
        target: TARGET.alphaWeb,
        deleted: false,
      },
      {
        id: SITE_ROW.alphaApi,
        groupId: GROUPS.alpha,
        name: "alpha-api",
        target: TARGET.alphaApi,
        deleted: false,
      },
      {
        id: SITE_ROW.bravoWeb,
        groupId: GROUPS.bravo,
        name: "alpha-web",
        target: TARGET.bravoWeb,
        deleted: false,
      },
      {
        id: SITE_ROW.alphaOld,
        groupId: GROUPS.alpha,
        name: "alpha-old",
        target: TARGET.alphaOld,
        deleted: true,
      },
    ];
    for (const row of sites) {
      await db.insert(rmResources).values({
        id: row.id,
        groupId: row.groupId,
        type: "Deniz.Web/sites",
        name: row.name,
        properties: SITE_PROPERTIES,
        tags: {},
        provisioningState: "Succeeded",
        backingType: "deploy_target",
        backingId: row.target,
        createdAt: new Date("2026-03-01T00:00:00.000Z"),
        createdBy: "portal",
        lastModifiedAt: new Date("2026-03-01T00:00:00.000Z"),
        lastModifiedBy: "portal",
        deletedAt: row.deleted ? new Date("2026-03-15T00:00:00.000Z") : null,
      });
    }

    for (const row of DEPLOYMENTS) {
      await db.insert(deployments).values({
        id: row.id,
        targetId: row.targetId,
        kind: row.kind,
        status: row.status,
        gitRef: row.gitRef,
        gitSha: row.gitSha,
        gitMessage: row.gitMessage,
        hostname: `${row.id}.forge.example.com`,
        memoryReservationMb: 256,
        memoryCeilingMb: 512,
        triggeredBy: "git",
        prNumber: row.kind === "preview" ? 4 : null,
        buildDurationMs: row.buildDurationMs,
        startedAt: row.startedAt === null ? null : at(row.startedAt),
        readyAt: row.readyAt === null ? null : at(row.readyAt),
        createdAt: at(row.createdAt),
      });
    }
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("access", () => {
    test("answers 401 without a session", async () => {
      expect((await get("/deployments", null)).status).toBe(401);
    });

    test("refuses a non-superuser exactly like /api/forge", async () => {
      const platform = await get("/deployments", userCookie);
      const forge = await app.request(`${API}/api/forge/overview`, {
        headers: { cookie: userCookie },
      });
      expect(platform.status).toBeGreaterThanOrEqual(400);
      expect(platform.status).toBeLessThan(500);
      expect(platform.status).toBe(forge.status);
    });
  });

  describe("listing", () => {
    test("lists live sites' deployments newest first", async () => {
      const page = await feed();
      expect(ids(page.value).slice(0, ORDERED_HEAD.length)).toEqual(
        ORDERED_HEAD,
      );
      expect(ids(page.value).slice(ORDERED_HEAD.length).sort()).toEqual(
        [...TIED_TAIL].sort(),
      );
      expect(page.value.length).toBe(ALL_LIVE.length);
      expect(page.nextCursor).toBeNull();
      expectNewestFirst(page.value);
    });

    test("excludes deployments of a soft-deleted site", async () => {
      expect(ids((await feed()).value)).not.toContain(DEP.d5);
    });

    test("excludes deployments of a target with no site", async () => {
      expect(ids((await feed()).value)).not.toContain(DEP.d6);
    });

    test("an item joins the run to its site", async () => {
      const item = (await feed()).value.find((entry) => entry.id === DEP.d1);
      expect(item).toBeDefined();
      if (item === undefined) return;
      expect(item.siteId).toBe(SITE_ID.alphaWeb);
      expect(item.site).toBe("alpha-web");
      expect(item.group).toBe("alpha");
      expect(item.kind).toBe("production");
      expect(item.status).toBe("ready");
      expect(item.gitRef).toBe("refs/heads/main");
      expect(item.gitSha).toBe(
        DEP.d1.replaceAll("-", "").slice(0, 32).padEnd(40, "0"),
      );
      expect(item.gitMessage).toBe("first release");
      expect(item.hostname).toBe(`${DEP.d1}.forge.example.com`);
      expect(Date.parse(item.createdAt)).toBe(
        Date.parse("2026-04-01T00:00:01.000Z"),
      );
      expect(Date.parse(item.startedAt ?? "")).toBe(
        Date.parse("2026-04-01T00:00:02.000Z"),
      );
      expect(Date.parse(item.readyAt ?? "")).toBe(
        Date.parse("2026-04-01T00:01:02.000Z"),
      );
      expect(item.buildDurationMs).toBe(60_000);
    });

    test("a run not yet started has null times and duration", async () => {
      const item = (await feed()).value.find((entry) => entry.id === DEP.d7);
      expect(item?.startedAt).toBeNull();
      expect(item?.readyAt).toBeNull();
      expect(item?.buildDurationMs).toBeNull();
      expect(item?.siteId).toBe(SITE_ID.alphaApi);
    });

    test("a site name shared across groups keeps each run in its own group", async () => {
      const items = (await feed()).value;
      const bravo = items.find((entry) => entry.id === DEP.d4);
      expect(bravo?.group).toBe("bravo");
      expect(bravo?.siteId).toBe(SITE_ID.bravoWeb);
      expect(bravo?.site).toBe("alpha-web");
    });
  });

  describe("filters", () => {
    test("group narrows to that group's sites", async () => {
      const page = await feed("?group=alpha");
      expect(ids(page.value).slice(0, 5)).toEqual([
        DEP.d3,
        DEP.d2,
        DEP.d8,
        DEP.d7,
        DEP.d1,
      ]);
      expect(ids(page.value).slice(5).sort()).toEqual([...TIED_TAIL].sort());
    });

    test("group and site narrow to one site", async () => {
      expect(ids((await feed("?group=alpha&site=alpha-web")).value)).toEqual([
        DEP.d2,
        DEP.d8,
        DEP.d1,
        DEP.d10,
      ]);
    });

    test("the same site name in another group is another site", async () => {
      expect(ids((await feed("?group=bravo&site=alpha-web")).value)).toEqual([
        DEP.d4,
        DEP.d9,
      ]);
    });

    test("status narrows to that status", async () => {
      expect(ids((await feed("?status=failed")).value)).toEqual([
        DEP.d2,
        DEP.d9,
      ]);
      expect(ids((await feed("?status=queued")).value)).toEqual([
        DEP.d8,
        DEP.d7,
      ]);
    });

    test("status ready leaves out the deleted site's and the orphan's runs", async () => {
      expect(ids((await feed("?status=ready")).value)).toEqual([
        DEP.d4,
        DEP.d1,
      ]);
    });

    test("filters combine", async () => {
      expect(
        ids((await feed("?group=alpha&site=alpha-web&status=queued")).value),
      ).toEqual([DEP.d8]);
    });

    test("a soft-deleted site has no runs", async () => {
      expect(await feed("?group=alpha&site=alpha-old")).toEqual({
        value: [],
        nextCursor: null,
      });
    });

    test("an unknown group is an empty page with a null cursor", async () => {
      expect(await feed("?group=nowhere")).toEqual({
        value: [],
        nextCursor: null,
      });
    });

    test("answers 400 for an unknown status", async () => {
      await expectError(await get("/deployments?status=done"), 400);
    });
  });

  describe("paging", () => {
    test("nextCursor is null when the page holds exactly the remaining rows", async () => {
      const page = await feed(`?limit=${ALL_LIVE.length}`);
      expect(page.value.length).toBe(ALL_LIVE.length);
      expect(page.nextCursor).toBeNull();
    });

    test("nextCursor is set when one more row exists, and leads to it", async () => {
      const full = ids((await feed()).value);
      const page = await feed(`?limit=${ALL_LIVE.length - 1}`);
      expect(ids(page.value)).toEqual(full.slice(0, -1));
      expect(page.nextCursor).not.toBeNull();
      const rest = await feed(
        `?limit=${ALL_LIVE.length - 1}&cursor=${encodeURIComponent(page.nextCursor ?? "")}`,
      );
      expect(ids(rest.value)).toEqual(full.slice(-1));
      expect(rest.nextCursor).toBeNull();
    });

    for (const limit of [1, 2, 3, 4]) {
      test(`following cursors at limit ${limit} yields the single-request order, ties included`, async () => {
        const full = ids((await feed()).value);
        expect(await followPages("", limit)).toEqual(full);
      });
    }

    test("following cursors keeps the filters", async () => {
      expect(await followPages("group=alpha&site=alpha-web", 1)).toEqual([
        DEP.d2,
        DEP.d8,
        DEP.d1,
        DEP.d10,
      ]);
      expect(await followPages("status=failed", 1)).toEqual([DEP.d2, DEP.d9]);
    });

    test("answers 400 for a malformed cursor", async () => {
      await expectError(await get("/deployments?cursor=not-a-cursor"), 400);
    });

    test("refuses limit 0 and limit 501", async () => {
      for (const limit of ["0", "501"]) {
        await expectError(await get(`/deployments?limit=${limit}`), 400);
      }
    });

    test("accepts limit 500", async () => {
      expect((await feed("?limit=500")).value.length).toBe(ALL_LIVE.length);
    });
  });
});
