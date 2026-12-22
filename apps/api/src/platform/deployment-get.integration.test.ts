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
 * the auth, registry, project and deploy tables are truncated.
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

function uuid(block: string, n: number): string {
  return `d0de0000-${block}-4000-8000-${String(n).padStart(12, "0")}`;
}

function at(iso: string): SQL<Date> {
  return sql<Date>`${iso}::timestamptz`;
}

const GROUP = uuid("0101", 1);
const PROJECT = uuid("0106", 1);

const TARGET = {
  web: uuid("0107", 1),
  old: uuid("0107", 2),
  orphan: uuid("0107", 3),
};

const SITE_ROW = {
  web: uuid("0102", 1),
  old: uuid("0102", 2),
};

const SITE_ID = "/resourceGroups/single/providers/Deniz.Web/sites/single-web";

const SITE_PROPERTIES = {
  projectSlug: "single",
  repository: { owner: "denizlg24", name: "single", productionBranch: "main" },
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
  ready: uuid("0105", 1),
  preview: uuid("0105", 2),
  queued: uuid("0105", 3),
  deletedSite: uuid("0105", 4),
  orphan: uuid("0105", 5),
};

const UNKNOWN = uuid("0105", 999);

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
  prNumber: number | null;
}

const DEPLOYMENTS: SeedDeployment[] = [
  {
    id: DEP.ready,
    targetId: TARGET.web,
    kind: "production",
    status: "ready",
    gitRef: "refs/heads/main",
    gitSha: "a".repeat(40),
    gitMessage: "ship it",
    createdAt: "2026-05-01T00:00:01.000Z",
    startedAt: "2026-05-01T00:00:02.000Z",
    readyAt: "2026-05-01T00:01:32.000Z",
    buildDurationMs: 90_000,
    prNumber: null,
  },
  {
    id: DEP.preview,
    targetId: TARGET.web,
    kind: "preview",
    status: "failed",
    gitRef: "refs/pull/7/head",
    gitSha: "b".repeat(40),
    gitMessage: null,
    createdAt: "2026-05-01T00:00:03.000Z",
    startedAt: "2026-05-01T00:00:04.000Z",
    readyAt: null,
    buildDurationMs: null,
    prNumber: 7,
  },
  {
    id: DEP.queued,
    targetId: TARGET.web,
    kind: "production",
    status: "queued",
    gitRef: "refs/heads/main",
    gitSha: "c".repeat(40),
    gitMessage: null,
    createdAt: "2026-05-01T00:00:05.000Z",
    startedAt: null,
    readyAt: null,
    buildDurationMs: null,
    prNumber: null,
  },
  {
    id: DEP.deletedSite,
    targetId: TARGET.old,
    kind: "production",
    status: "ready",
    gitRef: "refs/heads/main",
    gitSha: "d".repeat(40),
    gitMessage: null,
    createdAt: "2026-05-01T00:00:06.000Z",
    startedAt: null,
    readyAt: null,
    buildDurationMs: null,
    prNumber: null,
  },
  {
    id: DEP.orphan,
    targetId: TARGET.orphan,
    kind: "production",
    status: "ready",
    gitRef: "refs/heads/main",
    gitSha: "e".repeat(40),
    gitMessage: null,
    createdAt: "2026-05-01T00:00:07.000Z",
    startedAt: null,
    readyAt: null,
    buildDurationMs: null,
    prNumber: null,
  },
];

describeDb("GET /platform/v1/deployments/:deploymentId", () => {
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

  async function seedSuperuser(
    username: string,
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
      role: "admin",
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
      role: "superuser",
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

  async function get(path: string): Promise<Response> {
    return await app.request(`${BASE}${path}`, {
      headers: { cookie: superCookie },
    });
  }

  async function getOne(id: string): Promise<DeploymentFeedItem> {
    const response = await get(`/deployments/${id}`);
    const text = await response.text();
    expect(`${response.status} ${text.slice(0, 300)}`).toStartWith("200 ");
    return deploymentFeedItemSchema.parse(JSON.parse(text));
  }

  async function listed(): Promise<DeploymentFeedItem[]> {
    const response = await get("/deployments");
    const text = await response.text();
    expect(`${response.status} ${text.slice(0, 300)}`).toStartWith("200 ");
    return feedPageSchema.parse(JSON.parse(text)).value;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    const owner = await seedSuperuser("owner");
    superCookie = owner.cookie;

    await db.insert(projects).values({
      id: PROJECT,
      name: "Single",
      slug: "single",
      ownerId: owner.id,
    });

    for (const [id, name] of [
      [TARGET.web, "single-web"],
      [TARGET.old, "single-old"],
      [TARGET.orphan, "orphan"],
    ] as const) {
      await db.insert(deployTargets).values({
        id,
        projectId: PROJECT,
        name,
        repoOwner: "denizlg24",
        repoName: "single",
      });
    }

    await db.insert(rmResourceGroups).values({
      id: GROUP,
      name: "single",
      createdBy: "portal",
      lastModifiedBy: "portal",
    });

    for (const row of [
      {
        id: SITE_ROW.web,
        name: "single-web",
        target: TARGET.web,
        deleted: false,
      },
      {
        id: SITE_ROW.old,
        name: "single-old",
        target: TARGET.old,
        deleted: true,
      },
    ]) {
      await db.insert(rmResources).values({
        id: row.id,
        groupId: GROUP,
        type: "Deniz.Web/sites",
        name: row.name,
        properties: SITE_PROPERTIES,
        tags: {},
        provisioningState: "Succeeded",
        backingType: "deploy_target",
        backingId: row.target,
        createdAt: new Date("2026-04-01T00:00:00.000Z"),
        createdBy: "portal",
        lastModifiedAt: new Date("2026-04-01T00:00:00.000Z"),
        lastModifiedBy: "portal",
        deletedAt: row.deleted ? new Date("2026-04-15T00:00:00.000Z") : null,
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
        prNumber: row.prNumber,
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

  test("returns the deployment joined to its site", async () => {
    const item = await getOne(DEP.ready);
    expect(item.id).toBe(DEP.ready);
    expect(item.siteId).toBe(SITE_ID);
    expect(item.site).toBe("single-web");
    expect(item.group).toBe("single");
    expect(item.kind).toBe("production");
    expect(item.status).toBe("ready");
    expect(item.gitRef).toBe("refs/heads/main");
    expect(item.gitSha).toBe("a".repeat(40));
    expect(item.gitMessage).toBe("ship it");
    expect(item.hostname).toBe(`${DEP.ready}.forge.example.com`);
    expect(Date.parse(item.createdAt)).toBe(
      Date.parse("2026-05-01T00:00:01.000Z"),
    );
    expect(Date.parse(item.startedAt ?? "")).toBe(
      Date.parse("2026-05-01T00:00:02.000Z"),
    );
    expect(Date.parse(item.readyAt ?? "")).toBe(
      Date.parse("2026-05-01T00:01:32.000Z"),
    );
    expect(item.buildDurationMs).toBe(90_000);
  });

  test("returns a run that has not started with null times and duration", async () => {
    const item = await getOne(DEP.queued);
    expect(item.status).toBe("queued");
    expect(item.startedAt).toBeNull();
    expect(item.readyAt).toBeNull();
    expect(item.buildDurationMs).toBeNull();
    expect(item.gitMessage).toBeNull();
  });

  test("returns a preview run with its kind and ref", async () => {
    const item = await getOne(DEP.preview);
    expect(item.kind).toBe("preview");
    expect(item.status).toBe("failed");
    expect(item.gitRef).toBe("refs/pull/7/head");
  });

  test("returns exactly the item the feed lists for the same deployment", async () => {
    const feed = await listed();
    for (const id of [DEP.ready, DEP.preview, DEP.queued]) {
      const fromFeed = feed.find((entry) => entry.id === id);
      expect(fromFeed).toBeDefined();
      if (fromFeed === undefined) continue;
      expect(await getOne(id)).toEqual(fromFeed);
    }
  });

  test("answers 404 DEPLOYMENT_NOT_FOUND for an unknown deployment", async () => {
    const response = await get(`/deployments/${UNKNOWN}`);
    expect(response.status).toBe(404);
    const body = platformErrorResponseSchema.parse(await response.json());
    expect(body.error.code).toBe("DEPLOYMENT_NOT_FOUND");
  });

  test("answers 404 DEPLOYMENT_NOT_FOUND for a deployment whose target has no site", async () => {
    const response = await get(`/deployments/${DEP.orphan}`);
    expect(response.status).toBe(404);
    const body = platformErrorResponseSchema.parse(await response.json());
    expect(body.error.code).toBe("DEPLOYMENT_NOT_FOUND");
  });

  test("answers 404 DEPLOYMENT_NOT_FOUND for a deployment of a deleted site, as the feed omits it", async () => {
    const response = await get(`/deployments/${DEP.deletedSite}`);
    expect(response.status).toBe(404);
    const body = platformErrorResponseSchema.parse(await response.json());
    expect(body.error.code).toBe("DEPLOYMENT_NOT_FOUND");
  });

  test.each(["not-a-uuid", "12345", `${DEP.ready}x`])(
    "answers 400 for the non-uuid id %s",
    async (id) => {
      const response = await get(`/deployments/${id}`);
      expect(response.status).toBe(400);
    },
  );
});
