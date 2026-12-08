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
  deployDeploymentScreenshots,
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
import { saveDeploymentScreenshot } from "@repo/cloud-core/platform";
import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import {
  deploymentFeedItemSchema,
  deploymentScreenshotSchema,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import {
  type CapturedImage,
  DeploymentScreenshots,
  type ScreenshotClient,
  type ScreenshotRequest,
  ScreenshotUnavailableError,
} from "../deploy/screenshots";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project and deploy tables are truncated. The browser is
 * a fake `ScreenshotClient` injected through `DeploymentScreenshots`.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const TRUSTED_ORIGIN = "https://cloud.denizlg24.com";
const SHARE_SECRET = "platform-console-preview-share-secret-32-b";

function uuid(block: string, n: number): string {
  return `5c1d0000-${block}-4000-8000-${String(n).padStart(12, "0")}`;
}

const PROJECT = uuid("0006", 1);
const GROUPS = { alpha: uuid("0001", 1), bravo: uuid("0001", 2) };
const TARGET = {
  web: uuid("0007", 1),
  bare: uuid("0007", 2),
  bravo: uuid("0007", 3),
  shot: uuid("0007", 4),
};
const DEP = {
  /** alpha-web: older ready production, has an image. */
  older: uuid("0005", 1),
  /** alpha-web: newest ready production, has an image. */
  live: uuid("0005", 2),
  /** alpha-web: newer still, but building and imageless. */
  building: uuid("0005", 3),
  /** alpha-web: a newer preview with an image, not production. */
  preview: uuid("0005", 4),
  /** alpha-bare: ready production with no image. */
  bare: uuid("0005", 5),
  /** bravo-web: ready production with an image. */
  bravo: uuid("0005", 6),
  /** alpha-shot: ready production used by the re-capture tests. */
  shot: uuid("0005", 7),
  /** alpha-web: ready production with no image yet, for capture-without-image. */
  fresh: uuid("0005", 8),
};
const MISSING = uuid("0005", 999);

const SITE = {
  web: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-web",
  bare: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-bare",
  bravo: "/resourceGroups/bravo/providers/Deniz.Web/sites/bravo-web",
  shot: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-shot",
  missing: "/resourceGroups/alpha/providers/Deniz.Web/sites/alpha-nowhere",
};

const SITE_PROPERTIES = {
  projectSlug: "shots",
  repository: { owner: "denizlg24", name: "shots", productionBranch: "main" },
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

/** A WebP RIFF header followed by one byte that tells images apart. */
function webp(tag: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0x52,
    0x49,
    0x46,
    0x46,
    0x0d,
    0x00,
    0x00,
    0x00,
    0x57,
    0x45,
    0x42,
    0x50,
    0x56,
    0x50,
    0x38,
    0x20,
    tag,
  ]);
}

/** Returns a fresh image per call (tag 100, 101, …), or fails while `failing`. */
class FakeClient implements ScreenshotClient {
  readonly requests: ScreenshotRequest[] = [];
  failing = false;

  async capture(request: ScreenshotRequest): Promise<CapturedImage> {
    this.requests.push(request);
    if (this.failing) throw new ScreenshotUnavailableError("browser said no");
    return {
      bytes: webp(99 + this.requests.length),
      contentType: "image/webp",
      width: request.width,
      height: request.height,
    };
  }
}

const feedPageSchema = z.object({
  value: z.array(deploymentFeedItemSchema),
  nextCursor: z.string().nullable(),
});

describeDb("deployment screenshot routes", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [TRUSTED_ORIGIN],
  });
  const client = new FakeClient();

  function appWith(screenshots: DeploymentScreenshots | null) {
    return createCloudApiApp({
      auth,
      db,
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [TRUSTED_ORIGIN],
      resourceManager: resourceManagerRoutes({ db, kms: null, screenshots }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: SHARE_SECRET,
      }),
    });
  }

  const app = appWith(
    new DeploymentScreenshots({
      db,
      client,
      previewShareSecret: SHARE_SECRET,
      log: () => {},
      retryDelayMs: 0,
    }),
  );
  const unconfigured = appWith(null);

  let superCookie = "";

  async function seedUser(username: string): Promise<{
    id: string;
    cookie: string;
  }> {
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

  function get(
    path: string,
    options: { cookie?: string | null; ifNoneMatch?: string } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    const cookie = options.cookie === undefined ? superCookie : options.cookie;
    if (cookie !== null) headers.cookie = cookie;
    if (options.ifNoneMatch !== undefined)
      headers["if-none-match"] = options.ifNoneMatch;
    return Promise.resolve(app.request(`${BASE}${path}`, { headers }));
  }

  function capture(
    path: string,
    options: {
      cookie?: string | null;
      target?: ReturnType<typeof appWith>;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { origin: TRUSTED_ORIGIN };
    const cookie = options.cookie === undefined ? superCookie : options.cookie;
    if (cookie !== null) headers.cookie = cookie;
    return Promise.resolve(
      (options.target ?? app).request(`${BASE}${path}`, {
        method: "POST",
        headers,
      }),
    );
  }

  async function bytesOf(response: Response): Promise<Uint8Array> {
    return new Uint8Array(await response.arrayBuffer());
  }

  async function expectError(
    response: Response,
    status: number,
    code: string,
  ): Promise<void> {
    const text = await response.text();
    expect(`${response.status} ${text.slice(0, 300)}`).toStartWith(
      `${status} `,
    );
    const body = platformErrorResponseSchema.parse(JSON.parse(text));
    expect(body.error.code).toBe(code);
  }

  function expectImageHeaders(response: Response): void {
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cross-origin-resource-policy")).toBe(
      "cross-site",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  }

  const siteShot = (site: string) => `${site}/screenshot`;
  const depShot = (site: string, id: string) =>
    `${site}/deployments/${id}/screenshot`;

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployDeploymentScreenshots}, ${deployments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    const owner = await seedUser("owner");
    superCookie = owner.cookie;

    await db.insert(projects).values({
      id: PROJECT,
      name: "Shots",
      slug: "shots",
      ownerId: owner.id,
    });
    for (const [id, name] of [
      [TARGET.web, "alpha-web"],
      [TARGET.bare, "alpha-bare"],
      [TARGET.bravo, "bravo-web"],
      [TARGET.shot, "alpha-shot"],
    ] as const) {
      await db.insert(deployTargets).values({
        id,
        projectId: PROJECT,
        name,
        repoOwner: "denizlg24",
        repoName: "shots",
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
      { n: 1, group: GROUPS.alpha, name: "alpha-web", target: TARGET.web },
      { n: 2, group: GROUPS.alpha, name: "alpha-bare", target: TARGET.bare },
      { n: 3, group: GROUPS.bravo, name: "bravo-web", target: TARGET.bravo },
      { n: 4, group: GROUPS.alpha, name: "alpha-shot", target: TARGET.shot },
    ];
    for (const row of sites) {
      await db.insert(rmResources).values({
        id: uuid("0002", row.n),
        groupId: row.group,
        type: "Deniz.Web/sites",
        name: row.name,
        properties: SITE_PROPERTIES,
        tags: {},
        provisioningState: "Succeeded",
        backingType: "deploy_target",
        backingId: row.target,
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
        createdBy: "portal",
        lastModifiedAt: new Date("2026-11-01T00:00:00.000Z"),
        lastModifiedBy: "portal",
      });
    }

    const rows: Array<{
      id: string;
      target: string;
      kind: DeploymentKind;
      status: DeploymentStatus;
      at: string;
    }> = [
      {
        id: DEP.older,
        target: TARGET.web,
        kind: "production",
        status: "ready",
        at: "2026-12-01T01:00:00.000Z",
      },
      {
        id: DEP.fresh,
        target: TARGET.web,
        kind: "production",
        status: "ready",
        at: "2026-12-01T01:30:00.000Z",
      },
      {
        id: DEP.live,
        target: TARGET.web,
        kind: "production",
        status: "ready",
        at: "2026-12-01T02:00:00.000Z",
      },
      {
        id: DEP.building,
        target: TARGET.web,
        kind: "production",
        status: "building",
        at: "2026-12-01T03:00:00.000Z",
      },
      {
        id: DEP.preview,
        target: TARGET.web,
        kind: "preview",
        status: "ready",
        at: "2026-12-01T04:00:00.000Z",
      },
      {
        id: DEP.bare,
        target: TARGET.bare,
        kind: "production",
        status: "ready",
        at: "2026-12-01T02:00:00.000Z",
      },
      {
        id: DEP.bravo,
        target: TARGET.bravo,
        kind: "production",
        status: "ready",
        at: "2026-12-01T02:00:00.000Z",
      },
      {
        id: DEP.shot,
        target: TARGET.shot,
        kind: "production",
        status: "ready",
        at: "2026-12-01T02:00:00.000Z",
      },
    ];
    for (const row of rows) {
      const at = new Date(row.at);
      await db.insert(deployments).values({
        id: row.id,
        targetId: row.target,
        kind: row.kind,
        status: row.status,
        gitRef: row.kind === "preview" ? "refs/pull/7/head" : "main",
        gitSha: "a".repeat(40),
        hostname: `${row.id}.forge.example.com`,
        memoryReservationMb: 256,
        memoryCeilingMb: 512,
        triggeredBy: "git",
        prNumber: row.kind === "preview" ? 7 : null,
        createdAt: at,
        readyAt:
          row.status === "ready" ? new Date(at.getTime() + 60_000) : null,
      });
    }
    const images: Array<[string, number]> = [
      [DEP.older, 1],
      [DEP.live, 2],
      [DEP.preview, 3],
      [DEP.bravo, 4],
      [DEP.shot, 5],
    ];
    for (const [deploymentId, tag] of images) {
      await saveDeploymentScreenshot(db, {
        deploymentId,
        contentType: "image/webp",
        bytes: webp(tag),
        width: 1280,
        height: 800,
      });
    }
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("GET …/sites/{name}/screenshot", () => {
    test("serves the newest ready production deployment's image", async () => {
      const response = await get(siteShot(SITE.web));
      expect(response.status).toBe(200);
      expectImageHeaders(response);
      expect(await bytesOf(response)).toEqual(webp(2));
    });

    test("sends an ETag and a short private cache", async () => {
      const response = await get(siteShot(SITE.web));
      expect(response.headers.get("etag")?.length ?? 0).toBeGreaterThan(0);
      expect(response.headers.get("cache-control")).toBe("private, max-age=60");
    });

    test("answers 304 for a matching If-None-Match", async () => {
      const first = await get(siteShot(SITE.web));
      const etag = first.headers.get("etag");
      if (etag === null) throw new Error("no ETag");
      const second = await get(siteShot(SITE.web), { ifNoneMatch: etag });
      expect(second.status).toBe(304);
      expect((await bytesOf(second)).length).toBe(0);
    });

    test("answers 200 for an If-None-Match that does not match", async () => {
      const response = await get(siteShot(SITE.web), {
        ifNoneMatch: '"not-the-etag"',
      });
      expect(response.status).toBe(200);
      expect(await bytesOf(response)).toEqual(webp(2));
    });

    test("answers 404 SCREENSHOT_NOT_FOUND when the live deployment has no image", async () => {
      await expectError(
        await get(siteShot(SITE.bare)),
        404,
        "SCREENSHOT_NOT_FOUND",
      );
    });

    test("answers 404 SITE_NOT_FOUND for a site that does not exist", async () => {
      await expectError(
        await get(siteShot(SITE.missing)),
        404,
        "SITE_NOT_FOUND",
      );
    });

    test("answers 401 without a session", async () => {
      expect((await get(siteShot(SITE.web), { cookie: null })).status).toBe(
        401,
      );
    });
  });

  describe("GET …/deployments/{id}/screenshot", () => {
    test("serves that deployment's image, immutable", async () => {
      const response = await get(depShot(SITE.web, DEP.older));
      expect(response.status).toBe(200);
      expectImageHeaders(response);
      expect(response.headers.get("cache-control")).toBe(
        "private, max-age=31536000, immutable",
      );
      expect(await bytesOf(response)).toEqual(webp(1));
    });

    test("serves a preview deployment's image", async () => {
      const response = await get(depShot(SITE.web, DEP.preview));
      expect(response.status).toBe(200);
      expect(await bytesOf(response)).toEqual(webp(3));
    });

    test("answers 404 SCREENSHOT_NOT_FOUND for a deployment with no image", async () => {
      await expectError(
        await get(depShot(SITE.web, DEP.building)),
        404,
        "SCREENSHOT_NOT_FOUND",
      );
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for a deployment that does not exist", async () => {
      await expectError(
        await get(depShot(SITE.web, MISSING)),
        404,
        "DEPLOYMENT_NOT_FOUND",
      );
    });

    test("answers 404 for another site's deployment, even one with an image", async () => {
      const response = await get(depShot(SITE.web, DEP.bravo));
      expect(response.status).toBe(404);
      const body = platformErrorResponseSchema.parse(await response.json());
      expect(body.error.code).toBe("DEPLOYMENT_NOT_FOUND");
    });

    test("answers 404 SITE_NOT_FOUND for a site that does not exist", async () => {
      await expectError(
        await get(depShot(SITE.missing, DEP.older)),
        404,
        "SITE_NOT_FOUND",
      );
    });

    test("answers 401 without a session", async () => {
      expect(
        (await get(depShot(SITE.web, DEP.older), { cookie: null })).status,
      ).toBe(401);
    });
  });

  describe("POST …/deployments/{id}/screenshot", () => {
    test("re-captures synchronously and returns width, height and capturedAt", async () => {
      const before = Date.now();
      const calls = client.requests.length;
      const response = await capture(depShot(SITE.shot, DEP.shot));
      const text = await response.text();
      expect(`${response.status} ${text.slice(0, 300)}`).toStartWith("200 ");
      const body = deploymentScreenshotSchema.parse(JSON.parse(text));
      expect(client.requests.length).toBe(calls + 1);
      const request = client.requests.at(-1);
      expect(request?.url).toBe(`https://${DEP.shot}.forge.example.com/`);
      expect(body.width).toBe(request?.width ?? -1);
      expect(body.height).toBe(request?.height ?? -1);
      expect(Date.parse(body.capturedAt)).toBeGreaterThanOrEqual(
        before - 5_000,
      );

      const image = await get(depShot(SITE.shot, DEP.shot));
      expect(image.status).toBe(200);
      expect(await bytesOf(image)).toEqual(webp(99 + client.requests.length));
    });

    test("a re-capture changes the site screenshot's ETag", async () => {
      const first = await get(siteShot(SITE.shot));
      const etag = first.headers.get("etag");
      if (etag === null) throw new Error("no ETag");
      expect((await capture(depShot(SITE.shot, DEP.shot))).status).toBe(200);
      const second = await get(siteShot(SITE.shot));
      expect(second.headers.get("etag")).not.toBe(etag);
      const revalidated = await get(siteShot(SITE.shot), {
        ifNoneMatch: etag,
      });
      expect(revalidated.status).toBe(200);
      expect(await bytesOf(revalidated)).toEqual(
        webp(99 + client.requests.length),
      );
    });

    test("captures a ready deployment that had no image yet", async () => {
      const response = await capture(depShot(SITE.web, DEP.fresh));
      expect(response.status).toBe(200);
      const image = await get(depShot(SITE.web, DEP.fresh));
      expect(image.status).toBe(200);
    });

    test("answers 409 DEPLOYMENT_NOT_READY for a deployment that is not ready", async () => {
      const calls = client.requests.length;
      await expectError(
        await capture(depShot(SITE.web, DEP.building)),
        409,
        "DEPLOYMENT_NOT_READY",
      );
      expect(client.requests.length).toBe(calls);
    });

    test("answers 502 SCREENSHOT_FAILED when the browser cannot capture, keeping the old image", async () => {
      client.failing = true;
      try {
        await expectError(
          await capture(depShot(SITE.bravo, DEP.bravo)),
          502,
          "SCREENSHOT_FAILED",
        );
      } finally {
        client.failing = false;
      }
      const image = await get(depShot(SITE.bravo, DEP.bravo));
      expect(await bytesOf(image)).toEqual(webp(4));
    });

    test("answers 503 SCREENSHOTS_NOT_CONFIGURED without a screenshot client", async () => {
      await expectError(
        await capture(depShot(SITE.web, DEP.live), { target: unconfigured }),
        503,
        "SCREENSHOTS_NOT_CONFIGURED",
      );
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for another site's deployment", async () => {
      const calls = client.requests.length;
      await expectError(
        await capture(depShot(SITE.web, DEP.bravo)),
        404,
        "DEPLOYMENT_NOT_FOUND",
      );
      expect(client.requests.length).toBe(calls);
    });

    test("answers 404 SITE_NOT_FOUND for a site that does not exist", async () => {
      await expectError(
        await capture(depShot(SITE.missing, DEP.live)),
        404,
        "SITE_NOT_FOUND",
      );
    });

    test("answers 401 without a session", async () => {
      expect(
        (await capture(depShot(SITE.web, DEP.live), { cookie: null })).status,
      ).toBe(401);
    });
  });

  test("an unconfigured host still serves stored screenshots", async () => {
    const response = await unconfigured.request(
      `${BASE}${depShot(SITE.web, DEP.older)}`,
      { headers: { cookie: superCookie } },
    );
    expect(response.status).toBe(200);
    expect(await bytesOf(response)).toEqual(webp(1));
  });

  test("GET /platform/v1/deployments reports screenshot per deployment", async () => {
    const response = await get("/deployments?limit=100");
    const text = await response.text();
    expect(`${response.status} ${text.slice(0, 300)}`).toStartWith("200 ");
    const page = feedPageSchema.parse(JSON.parse(text));
    const flags = new Map(page.value.map((item) => [item.id, item.screenshot]));
    expect(flags.get(DEP.older)).toBe(true);
    expect(flags.get(DEP.live)).toBe(true);
    expect(flags.get(DEP.preview)).toBe(true);
    expect(flags.get(DEP.bravo)).toBe(true);
    expect(flags.get(DEP.building)).toBe(false);
    expect(flags.get(DEP.bare)).toBe(false);
  });
});
