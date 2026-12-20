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
  deploySiteIcons,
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
import { type StoredSiteIcon, saveSiteIcon } from "@repo/cloud-core/platform";
import type { DeploymentStatus } from "@repo/schemas/cloud";
import {
  type IconIndex,
  iconIndexSchema,
  platformErrorResponseSchema,
  type SiteIconContentType,
  type SiteIconEntry,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy and icon tables are truncated. Icons are
 * stored directly with `saveSiteIcon`; nothing is fetched.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const TRUSTED_ORIGIN = "https://cloud.denizlg24.com";
const SHARE_SECRET = "platform-console-preview-share-secret-32-b";

function uuid(block: string, n: number): string {
  return `1c0e0000-${block}-4000-8000-${String(n).padStart(12, "0")}`;
}

const PROJECT = uuid("0006", 1);

interface SiteSeed {
  n: number;
  group: "alpha" | "bravo" | "charlie" | "delta";
  name: string;
  /** Ready times of its production deployments; empty when never ready. */
  readyAt: string[];
  icon: {
    contentType: SiteIconContentType;
    bytes: Uint8Array<ArrayBuffer>;
  } | null;
}

const GROUPS: Record<
  SiteSeed["group"],
  { id: string; tags: Record<string, string> }
> = {
  /** product tag names the older of its two sites. */
  alpha: { id: uuid("0001", 1), tags: { product: "alpha-app" } },
  /** no product tag: the newest ready site speaks for it. */
  bravo: { id: uuid("0001", 2), tags: {} },
  /** one site and no icon at all. */
  charlie: { id: uuid("0001", 3), tags: {} },
  /** two iconed sites never ready: the name that sorts first wins. */
  delta: { id: uuid("0001", 4), tags: {} },
};

const PNG_A = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
]);
const PNG_B = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2,
]);
const SVG_C = new TextEncoder().encode(
  "<svg xmlns='http://www.w3.org/2000/svg' id='c'/>",
);
const ICO_D = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 4]);
const PNG_E = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5,
]);
const PNG_F = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 6,
]);

function owned(view: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(view.length);
  copy.set(view);
  return copy;
}

const SITES: SiteSeed[] = [
  {
    n: 1,
    group: "alpha",
    name: "alpha-app",
    readyAt: ["2026-12-01T01:00:00.000Z"],
    icon: { contentType: "image/png", bytes: owned(PNG_A) },
  },
  {
    n: 2,
    group: "alpha",
    name: "alpha-web",
    readyAt: ["2026-12-01T01:00:00.000Z", "2026-12-01T05:00:00.000Z"],
    icon: { contentType: "image/png", bytes: owned(PNG_B) },
  },
  {
    n: 3,
    group: "bravo",
    name: "bravo-old",
    readyAt: ["2026-12-01T01:00:00.000Z"],
    icon: { contentType: "image/svg+xml", bytes: owned(SVG_C) },
  },
  {
    n: 4,
    group: "bravo",
    name: "bravo-new",
    readyAt: ["2026-11-01T01:00:00.000Z", "2026-12-01T03:00:00.000Z"],
    icon: { contentType: "image/x-icon", bytes: owned(ICO_D) },
  },
  {
    n: 5,
    group: "charlie",
    name: "charlie-web",
    readyAt: ["2026-12-01T01:00:00.000Z"],
    icon: null,
  },
  {
    n: 6,
    group: "delta",
    name: "delta-b",
    readyAt: [],
    icon: { contentType: "image/png", bytes: owned(PNG_F) },
  },
  {
    n: 7,
    group: "delta",
    name: "delta-a",
    readyAt: [],
    icon: { contentType: "image/png", bytes: owned(PNG_E) },
  },
];

function sitePath(group: string, name: string): string {
  return `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`;
}

const SITE_PROPERTIES = {
  projectSlug: "icons",
  repository: { owner: "denizlg24", name: "icons", productionBranch: "main" },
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

function sortEntries(entries: readonly SiteIconEntry[]): SiteIconEntry[] {
  return [...entries].sort((a, b) =>
    `${a.group}/${a.site}`.localeCompare(`${b.group}/${b.site}`),
  );
}

describeDb("site icon routes", () => {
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
  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [TRUSTED_ORIGIN],
    resourceManager: resourceManagerRoutes({ db, kms: null }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: SHARE_SECRET,
    }),
  });

  let superCookie = "";
  const stored = new Map<string, StoredSiteIcon>();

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

  async function expectOk(response: Response): Promise<Uint8Array> {
    const body = await bytesOf(response);
    const preview = new TextDecoder().decode(body.slice(0, 300));
    expect(`${response.status} ${preview}`).toStartWith("200 ");
    return body;
  }

  function hashOf(site: string): string {
    const icon = stored.get(site);
    if (icon === undefined) throw new Error(`no stored icon for ${site}`);
    return icon.hash;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deploySiteIcons}, ${deployments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    const owner = await seedUser("owner");
    superCookie = owner.cookie;

    await db.insert(projects).values({
      id: PROJECT,
      name: "Icons",
      slug: "icons",
      ownerId: owner.id,
    });
    for (const [groupName, group] of Object.entries(GROUPS)) {
      await db.insert(rmResourceGroups).values({
        id: group.id,
        name: groupName,
        tags: group.tags,
        createdBy: "portal",
        lastModifiedBy: "portal",
      });
    }

    let deployment = 0;
    for (const site of SITES) {
      const targetId = uuid("0007", site.n);
      await db.insert(deployTargets).values({
        id: targetId,
        projectId: PROJECT,
        name: site.name,
        repoOwner: "denizlg24",
        repoName: "icons",
      });
      await db.insert(rmResources).values({
        id: uuid("0002", site.n),
        groupId: GROUPS[site.group].id,
        type: "Deniz.Web/sites",
        name: site.name,
        properties: SITE_PROPERTIES,
        tags: {},
        provisioningState: "Succeeded",
        backingType: "deploy_target",
        backingId: targetId,
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
        createdBy: "portal",
        lastModifiedAt: new Date("2026-11-01T00:00:00.000Z"),
        lastModifiedBy: "portal",
      });
      for (const readyAt of site.readyAt) {
        deployment += 1;
        const ready = new Date(readyAt);
        const status: DeploymentStatus = "ready";
        await db.insert(deployments).values({
          id: uuid("0005", deployment),
          targetId,
          kind: "production",
          status,
          gitRef: "main",
          gitSha: "a".repeat(40),
          hostname: `${site.name}-${deployment}.forge.example.com`,
          memoryReservationMb: 256,
          memoryCeilingMb: 512,
          triggeredBy: "git",
          prNumber: null,
          createdAt: new Date(ready.getTime() - 60_000),
          readyAt: ready,
        });
      }
      if (site.icon !== null) {
        const icon = await saveSiteIcon(db, targetId, {
          contentType: site.icon.contentType,
          bytes: site.icon.bytes,
          sourceUrl: `https://${site.name}.example.com/favicon`,
        });
        stored.set(site.name, icon);
      }
    }
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("GET …/sites/{name}/icon", () => {
    test("serves the stored bytes in their content type", async () => {
      const response = await get(`${sitePath("alpha", "alpha-app")}/icon`);
      expect(await expectOk(response)).toEqual(PNG_A);
      expect(response.headers.get("content-type")).toBe("image/png");
    });

    test("serves an SVG icon as image/svg+xml", async () => {
      const response = await get(`${sitePath("bravo", "bravo-old")}/icon`);
      expect(await expectOk(response)).toEqual(SVG_C);
      expect(response.headers.get("content-type")).toBe("image/svg+xml");
    });

    test("sends an ETag, a one-hour private cache, CORP cross-site and nosniff", async () => {
      const response = await get(`${sitePath("alpha", "alpha-web")}/icon`);
      await expectOk(response);
      expect(response.headers.get("etag")?.length ?? 0).toBeGreaterThan(0);
      expect(response.headers.get("cache-control")).toBe(
        "private, max-age=3600",
      );
      expect(response.headers.get("cross-origin-resource-policy")).toBe(
        "cross-site",
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    });

    test("different icons carry different ETags", async () => {
      const a = await get(`${sitePath("alpha", "alpha-app")}/icon`);
      const b = await get(`${sitePath("alpha", "alpha-web")}/icon`);
      expect(a.headers.get("etag")).not.toBe(b.headers.get("etag"));
    });

    test("answers 304 with no body for a matching If-None-Match", async () => {
      const first = await get(`${sitePath("alpha", "alpha-app")}/icon`);
      const etag = first.headers.get("etag");
      if (etag === null) throw new Error("no ETag");
      const second = await get(`${sitePath("alpha", "alpha-app")}/icon`, {
        ifNoneMatch: etag,
      });
      expect(second.status).toBe(304);
      expect((await bytesOf(second)).length).toBe(0);
    });

    test("answers 200 for an If-None-Match that does not match", async () => {
      const other = await get(`${sitePath("alpha", "alpha-web")}/icon`);
      const otherEtag = other.headers.get("etag");
      if (otherEtag === null) throw new Error("no ETag");
      const response = await get(`${sitePath("alpha", "alpha-app")}/icon`, {
        ifNoneMatch: otherEtag,
      });
      expect(await expectOk(response)).toEqual(PNG_A);
    });

    async function etagOf(path: string): Promise<string> {
      const response = await get(path);
      await expectOk(response);
      const etag = response.headers.get("etag");
      if (etag === null) throw new Error("no ETag");
      return etag;
    }

    function weak(etag: string): string {
      return `W/${etag.startsWith("W/") ? etag.slice(2) : etag}`;
    }

    test("answers 304 for If-None-Match: *", async () => {
      const response = await get(`${sitePath("alpha", "alpha-app")}/icon`, {
        ifNoneMatch: "*",
      });
      expect(response.status).toBe(304);
      expect((await bytesOf(response)).length).toBe(0);
    });

    test("answers 304 for the weak form of the current ETag", async () => {
      const path = `${sitePath("alpha", "alpha-app")}/icon`;
      const etag = await etagOf(path);
      const response = await get(path, { ifNoneMatch: weak(etag) });
      expect(response.status).toBe(304);
      expect((await bytesOf(response)).length).toBe(0);
    });

    test("answers 304 when a comma-separated list contains the current ETag", async () => {
      const path = `${sitePath("alpha", "alpha-app")}/icon`;
      const etag = await etagOf(path);
      const response = await get(path, {
        ifNoneMatch: `"stale-one", ${etag}, "stale-two"`,
      });
      expect(response.status).toBe(304);
      expect((await bytesOf(response)).length).toBe(0);
    });

    test("answers 304 when the current ETag ends a list without spaces", async () => {
      const path = `${sitePath("alpha", "alpha-app")}/icon`;
      const etag = await etagOf(path);
      const response = await get(path, {
        ifNoneMatch: `"stale-one",${etag}`,
      });
      expect(response.status).toBe(304);
    });

    test("answers 200 with the image for an unrelated tag", async () => {
      const response = await get(`${sitePath("alpha", "alpha-app")}/icon`, {
        ifNoneMatch: '"not-this-icon"',
      });
      expect(await expectOk(response)).toEqual(PNG_A);
      expect(response.headers.get("content-type")).toBe("image/png");
    });

    test("answers 200 with the image for a list none of whose tags match", async () => {
      const other = await etagOf(`${sitePath("alpha", "alpha-web")}/icon`);
      const response = await get(`${sitePath("alpha", "alpha-app")}/icon`, {
        ifNoneMatch: `"stale-one", ${other}, W/"stale-two"`,
      });
      expect(await expectOk(response)).toEqual(PNG_A);
    });

    test("the group icon route also answers 304 for its site's ETag in a list", async () => {
      const etag = await etagOf("/resourceGroups/alpha/icon");
      const response = await get("/resourceGroups/alpha/icon", {
        ifNoneMatch: `"stale", ${weak(etag)}`,
      });
      expect(response.status).toBe(304);
    });

    test("answers 404 ICON_NOT_FOUND for a site with no icon", async () => {
      await expectError(
        await get(`${sitePath("charlie", "charlie-web")}/icon`),
        404,
        "ICON_NOT_FOUND",
      );
    });

    test("answers 401 without a session", async () => {
      const response = await get(`${sitePath("alpha", "alpha-app")}/icon`, {
        cookie: null,
      });
      expect(response.status).toBe(401);
    });
  });

  describe("GET /resourceGroups/{g}/icon", () => {
    test("serves the site named like the group's product tag, even when another is newer", async () => {
      const response = await get("/resourceGroups/alpha/icon");
      expect(await expectOk(response)).toEqual(PNG_A);
      expect(response.headers.get("content-type")).toBe("image/png");
    });

    test("without a product tag, serves the site with the newest ready production deployment", async () => {
      const response = await get("/resourceGroups/bravo/icon");
      expect(await expectOk(response)).toEqual(ICO_D);
      expect(response.headers.get("content-type")).toBe("image/x-icon");
    });

    test("when no site was ever ready, serves the name that sorts first", async () => {
      const response = await get("/resourceGroups/delta/icon");
      expect(await expectOk(response)).toEqual(PNG_E);
    });

    test("answers 404 ICON_NOT_FOUND for a group with no icon", async () => {
      await expectError(
        await get("/resourceGroups/charlie/icon"),
        404,
        "ICON_NOT_FOUND",
      );
    });

    test("answers 401 without a session", async () => {
      const response = await get("/resourceGroups/alpha/icon", {
        cookie: null,
      });
      expect(response.status).toBe(401);
    });
  });

  describe("GET /icons", () => {
    async function index(): Promise<IconIndex> {
      const response = await get("/icons");
      const text = await response.text();
      expect(`${response.status} ${text.slice(0, 300)}`).toStartWith("200 ");
      return iconIndexSchema.parse(JSON.parse(text));
    }

    test("lists every site that has an icon, with its stored hash", async () => {
      const { sites } = await index();
      expect(sortEntries(sites)).toEqual(
        sortEntries([
          { group: "alpha", site: "alpha-app", hash: hashOf("alpha-app") },
          { group: "alpha", site: "alpha-web", hash: hashOf("alpha-web") },
          { group: "bravo", site: "bravo-old", hash: hashOf("bravo-old") },
          { group: "bravo", site: "bravo-new", hash: hashOf("bravo-new") },
          { group: "delta", site: "delta-b", hash: hashOf("delta-b") },
          { group: "delta", site: "delta-a", hash: hashOf("delta-a") },
        ]),
      );
    });

    test("lists each group that has an icon with the site it comes from", async () => {
      const { groups } = await index();
      expect(sortEntries(groups)).toEqual(
        sortEntries([
          { group: "alpha", site: "alpha-app", hash: hashOf("alpha-app") },
          { group: "bravo", site: "bravo-new", hash: hashOf("bravo-new") },
          { group: "delta", site: "delta-a", hash: hashOf("delta-a") },
        ]),
      );
    });

    test("leaves out sites and groups without an icon", async () => {
      const { sites, groups } = await index();
      expect(sites.map((entry) => entry.site)).not.toContain("charlie-web");
      expect(groups.map((entry) => entry.group)).not.toContain("charlie");
    });

    test("answers 401 without a session", async () => {
      expect((await get("/icons", { cookie: null })).status).toBe(401);
    });
  });
});
