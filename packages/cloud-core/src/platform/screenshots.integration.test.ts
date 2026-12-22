import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import {
  deploymentFeedQuerySchema,
  type ParsedResourceId,
  parseResourceId,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createDb } from "../db";
import {
  deployDeploymentScreenshots,
  deployments,
  deployTargets,
  projects,
  rmActivity,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "../db/schema";
import { CloudCoreError } from "../errors";
import {
  getSiteDeploymentScreenshot,
  getSiteProductionScreenshot,
  listDeploymentFeed,
  loadCapturableDeployment,
  type ScreenshotInput,
  saveDeploymentScreenshot,
} from "./index";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the registry, project and deploy tables are truncated before every test.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const PROJECT = "5c0e0000-0000-4000-8000-000000000001";
const OWNER = "5c0e0000-0000-4000-8000-0000000000ff";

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

let sequence = 0;
function uuid(block: string): string {
  sequence += 1;
  return `5c0e0000-${block}-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function siteId(group: string, name: string): ParsedResourceId {
  const parsed = parseResourceId(
    `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`,
  );
  if (parsed === null)
    throw new Error(`fixture id ${group}/${name} is invalid`);
  return parsed;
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

function image(
  deploymentId: string,
  tag: number,
  size: { width: number; height: number } = { width: 1280, height: 800 },
): ScreenshotInput {
  return {
    deploymentId,
    contentType: "image/webp",
    bytes: webp(tag),
    width: size.width,
    height: size.height,
  };
}

async function failure(
  promise: Promise<unknown>,
): Promise<{ status: number; code: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CloudCoreError)
      return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error("expected a rejection");
}

describeDb("deployment screenshots", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const groups = new Map<string, string>();

  async function group(name: string): Promise<string> {
    const existing = groups.get(name);
    if (existing !== undefined) return existing;
    const id = uuid("0001");
    await db.insert(rmResourceGroups).values({
      id,
      name,
      createdBy: "portal",
      lastModifiedBy: "portal",
    });
    groups.set(name, id);
    return id;
  }

  /** A deploy target and the site resource backed by it; returns the target id. */
  async function site(groupName: string, name: string): Promise<string> {
    const targetId = uuid("0002");
    await db.insert(deployTargets).values({
      id: targetId,
      projectId: PROJECT,
      name: `${groupName}-${name}`,
      repoOwner: "denizlg24",
      repoName: "shots",
    });
    await db.insert(rmResources).values({
      id: uuid("0003"),
      groupId: await group(groupName),
      type: "Deniz.Web/sites",
      name,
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
    return targetId;
  }

  interface DeploymentSeed {
    kind?: DeploymentKind;
    status?: DeploymentStatus;
    /** createdAt and readyAt move together, so "newest" means the same either way. */
    at?: string;
  }

  async function deployment(
    targetId: string,
    seed: DeploymentSeed = {},
  ): Promise<string> {
    const id = uuid("0004");
    const kind = seed.kind ?? "production";
    const status = seed.status ?? "ready";
    const at = new Date(seed.at ?? "2026-12-01T00:00:00.000Z");
    await db.insert(deployments).values({
      id,
      targetId,
      kind,
      status,
      gitRef: "main",
      gitSha: "a".repeat(40),
      hostname: `${id}.forge.example.com`,
      memoryReservationMb: 256,
      memoryCeilingMb: 512,
      triggeredBy: "git",
      prNumber: kind === "preview" ? 7 : null,
      createdAt: at,
      readyAt: status === "ready" ? new Date(at.getTime() + 60_000) : null,
    });
    return id;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
  });

  beforeEach(async () => {
    groups.clear();
    await db.execute(
      sql`TRUNCATE TABLE ${deployDeploymentScreenshots}, ${deployments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${users} CASCADE`,
    );
    await db.insert(users).values({
      id: OWNER,
      email: "owner@example.com",
      passwordHash: "not-a-real-hash",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      username: "owner",
    });
    await db.insert(projects).values({
      id: PROJECT,
      name: "Shots",
      slug: "shots",
      ownerId: OWNER,
    });
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("saveDeploymentScreenshot and getSiteDeploymentScreenshot", () => {
    test("stores bytes, content type, width and height and reads them back", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target);
      const before = Date.now();
      const saved = await saveDeploymentScreenshot(
        db,
        image(id, 1, { width: 1024, height: 640 }),
      );
      expect(saved.deploymentId).toBe(id);
      expect(saved.capturedAt).toBeInstanceOf(Date);
      expect(saved.capturedAt.getTime()).toBeGreaterThanOrEqual(before - 5_000);

      const read = await getSiteDeploymentScreenshot(
        db,
        siteId("alpha", "web"),
        id,
      );
      expect(read.deploymentId).toBe(id);
      expect(read.contentType).toBe("image/webp");
      expect(new Uint8Array(read.bytes)).toEqual(webp(1));
      expect(read.width).toBe(1024);
      expect(read.height).toBe(640);
      expect(read.capturedAt.getTime()).toBe(saved.capturedAt.getTime());
    });

    test("a second capture of the same deployment replaces the first", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target);
      await saveDeploymentScreenshot(db, image(id, 1));
      await saveDeploymentScreenshot(
        db,
        image(id, 2, { width: 800, height: 600 }),
      );
      const read = await getSiteDeploymentScreenshot(
        db,
        siteId("alpha", "web"),
        id,
      );
      expect(new Uint8Array(read.bytes)).toEqual(webp(2));
      expect(read.width).toBe(800);
      expect(read.height).toBe(600);
      const rows = await db
        .select({ id: deployDeploymentScreenshots.deploymentId })
        .from(deployDeploymentScreenshots)
        .where(eq(deployDeploymentScreenshots.deploymentId, id));
      expect(rows).toHaveLength(1);
    });

    test("answers 404 SCREENSHOT_NOT_FOUND for a deployment with no image", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target);
      expect(
        await failure(
          getSiteDeploymentScreenshot(db, siteId("alpha", "web"), id),
        ),
      ).toEqual({ status: 404, code: "SCREENSHOT_NOT_FOUND" });
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for another site's deployment, image or not", async () => {
      await site("alpha", "web");
      const other = await site("bravo", "web");
      const id = await deployment(other);
      await saveDeploymentScreenshot(db, image(id, 3));
      expect(
        await failure(
          getSiteDeploymentScreenshot(db, siteId("alpha", "web"), id),
        ),
      ).toEqual({ status: 404, code: "DEPLOYMENT_NOT_FOUND" });
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for a deployment that does not exist", async () => {
      await site("alpha", "web");
      expect(
        await failure(
          getSiteDeploymentScreenshot(
            db,
            siteId("alpha", "web"),
            "5c0e0000-ffff-4000-8000-000000000000",
          ),
        ),
      ).toEqual({ status: 404, code: "DEPLOYMENT_NOT_FOUND" });
    });

    test("answers 404 SITE_NOT_FOUND for a site that does not exist", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target);
      await saveDeploymentScreenshot(db, image(id, 1));
      expect(
        await failure(
          getSiteDeploymentScreenshot(db, siteId("alpha", "missing"), id),
        ),
      ).toEqual({ status: 404, code: "SITE_NOT_FOUND" });
    });
  });

  describe("getSiteProductionScreenshot", () => {
    test("returns the newest ready production deployment's image", async () => {
      const target = await site("alpha", "web");
      const older = await deployment(target, { at: "2026-12-01T01:00:00Z" });
      const newest = await deployment(target, { at: "2026-12-01T02:00:00Z" });
      const preview = await deployment(target, {
        kind: "preview",
        at: "2026-12-01T03:00:00Z",
      });
      const failed = await deployment(target, {
        status: "failed",
        at: "2026-12-01T04:00:00Z",
      });
      await saveDeploymentScreenshot(db, image(older, 1));
      await saveDeploymentScreenshot(db, image(newest, 2));
      await saveDeploymentScreenshot(db, image(preview, 3));
      await saveDeploymentScreenshot(db, image(failed, 4));

      const read = await getSiteProductionScreenshot(
        db,
        siteId("alpha", "web"),
      );
      expect(read.deploymentId).toBe(newest);
      expect(new Uint8Array(read.bytes)).toEqual(webp(2));
    });

    test("ignores other sites' deployments", async () => {
      const alpha = await site("alpha", "web");
      const bravo = await site("bravo", "web");
      const own = await deployment(alpha, { at: "2026-12-01T01:00:00Z" });
      const foreign = await deployment(bravo, { at: "2026-12-01T05:00:00Z" });
      await saveDeploymentScreenshot(db, image(own, 1));
      await saveDeploymentScreenshot(db, image(foreign, 9));
      const read = await getSiteProductionScreenshot(
        db,
        siteId("alpha", "web"),
      );
      expect(read.deploymentId).toBe(own);
    });

    test("does not fall back to an older image when the newest ready production deployment has none", async () => {
      const target = await site("alpha", "web");
      const older = await deployment(target, { at: "2026-12-01T01:00:00Z" });
      await deployment(target, { at: "2026-12-01T02:00:00Z" });
      await saveDeploymentScreenshot(db, image(older, 1));
      const result = await failure(
        getSiteProductionScreenshot(db, siteId("alpha", "web")),
      );
      expect(result.status).toBe(404);
    });

    test("is a 404 for a site with no deployments", async () => {
      await site("alpha", "web");
      const result = await failure(
        getSiteProductionScreenshot(db, siteId("alpha", "web")),
      );
      expect(result.status).toBe(404);
    });

    test("answers 404 SITE_NOT_FOUND for a site that does not exist", async () => {
      await site("alpha", "web");
      expect(
        await failure(getSiteProductionScreenshot(db, siteId("alpha", "nope"))),
      ).toEqual({ status: 404, code: "SITE_NOT_FOUND" });
    });
  });

  test("deleting a deployment deletes its screenshot", async () => {
    const target = await site("alpha", "web");
    const id = await deployment(target);
    await saveDeploymentScreenshot(db, image(id, 1));
    await db.delete(deployments).where(eq(deployments.id, id));
    const rows = await db
      .select({ id: deployDeploymentScreenshots.deploymentId })
      .from(deployDeploymentScreenshots)
      .where(eq(deployDeploymentScreenshots.deploymentId, id));
    expect(rows).toHaveLength(0);
  });

  describe("loadCapturableDeployment", () => {
    test("returns the deployment's id, kind, status and hostname", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target, {
        kind: "preview",
        status: "building",
      });
      expect(
        await loadCapturableDeployment(db, siteId("alpha", "web"), id),
      ).toEqual({
        id,
        kind: "preview",
        status: "building",
        hostname: `${id}.forge.example.com`,
      });
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for another site's deployment", async () => {
      await site("alpha", "web");
      const other = await site("bravo", "web");
      const id = await deployment(other);
      expect(
        await failure(loadCapturableDeployment(db, siteId("alpha", "web"), id)),
      ).toEqual({ status: 404, code: "DEPLOYMENT_NOT_FOUND" });
    });
  });

  test("listDeploymentFeed reports screenshot true only for deployments with a stored image", async () => {
    const target = await site("alpha", "web");
    const withImage = await deployment(target, { at: "2026-12-01T01:00:00Z" });
    const without = await deployment(target, { at: "2026-12-01T02:00:00Z" });
    const building = await deployment(target, {
      status: "building",
      at: "2026-12-01T03:00:00Z",
    });
    await saveDeploymentScreenshot(db, image(withImage, 1));

    const page = await listDeploymentFeed(
      db,
      deploymentFeedQuerySchema.parse({}),
    );
    const flags = new Map(page.value.map((item) => [item.id, item.screenshot]));
    expect(flags.get(withImage)).toBe(true);
    expect(flags.get(without)).toBe(false);
    expect(flags.get(building)).toBe(false);
  });
});
