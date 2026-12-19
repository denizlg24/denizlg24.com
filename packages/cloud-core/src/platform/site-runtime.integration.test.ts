import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import { type ParsedResourceId, parseResourceId } from "@repo/schemas/platform";
import { sql } from "drizzle-orm";

import { createDb } from "../db";
import {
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
import { loadSiteDeployment, resolveSiteContainer } from "./index";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the registry, project and deploy tables are truncated before every test.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const PROJECT = "51e70000-0000-4000-8000-000000000001";
const OWNER = "51e70000-0000-4000-8000-0000000000ff";

const SITE_PROPERTIES = {
  projectSlug: "runtime",
  repository: { owner: "denizlg24", name: "runtime", productionBranch: "main" },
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
  return `51e70000-${block}-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function siteId(group: string, name: string): ParsedResourceId {
  const parsed = parseResourceId(
    `/resourceGroups/${group}/providers/Deniz.Web/sites/${name}`,
  );
  if (parsed === null)
    throw new Error(`fixture id ${group}/${name} is invalid`);
  return parsed;
}

function containerId(n: number): string {
  return n.toString(16).padStart(4, "0").repeat(16);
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

describeDb("site runtime resolution", () => {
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
  async function site(
    groupName: string,
    name: string,
    options: { deleted?: boolean } = {},
  ): Promise<string> {
    const targetId = uuid("0002");
    await db.insert(deployTargets).values({
      id: targetId,
      projectId: PROJECT,
      name: `${groupName}-${name}`,
      repoOwner: "denizlg24",
      repoName: "runtime",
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
      deletedAt: options.deleted ? new Date("2026-11-15T00:00:00.000Z") : null,
    });
    return targetId;
  }

  interface DeploymentSeed {
    kind?: DeploymentKind;
    status?: DeploymentStatus;
    containerId?: string | null;
    createdAt?: string;
    readyAt?: string | null;
    stoppedAt?: string | null;
  }

  async function deployment(
    targetId: string,
    seed: DeploymentSeed = {},
  ): Promise<string> {
    const id = uuid("0004");
    const kind = seed.kind ?? "production";
    await db.insert(deployments).values({
      id,
      targetId,
      kind,
      status: seed.status ?? "ready",
      gitRef: "main",
      gitSha: "a".repeat(40),
      hostname: `${id}.forge.example.com`,
      containerId:
        seed.containerId === undefined
          ? containerId(sequence)
          : seed.containerId,
      memoryReservationMb: 256,
      memoryCeilingMb: 512,
      triggeredBy: "git",
      prNumber: kind === "preview" ? 7 : null,
      createdAt: new Date(seed.createdAt ?? "2026-12-01T00:00:00.000Z"),
      readyAt:
        seed.readyAt === null
          ? null
          : new Date(seed.readyAt ?? "2026-12-01T00:05:00.000Z"),
      stoppedAt: seed.stoppedAt ? new Date(seed.stoppedAt) : null,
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
      sql`TRUNCATE TABLE ${deployments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${users} CASCADE`,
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
      name: "Runtime",
      slug: "runtime",
      ownerId: OWNER,
    });
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("resolveSiteContainer without a deployment", () => {
    test("picks the ready production deployment with the newest readyAt", async () => {
      const target = await site("alpha", "web");
      await deployment(target, {
        createdAt: "2026-12-01T03:00:00.000Z",
        readyAt: "2026-12-01T03:01:00.000Z",
      });
      const newest = await deployment(target, {
        createdAt: "2026-12-01T01:00:00.000Z",
        readyAt: "2026-12-01T04:00:00.000Z",
      });
      await deployment(target, {
        createdAt: "2026-12-01T02:00:00.000Z",
        readyAt: "2026-12-01T02:01:00.000Z",
      });
      const resolved = await resolveSiteContainer(db, siteId("alpha", "web"));
      expect(resolved.id).toBe(newest);
    });

    test("returns the deployment's target, kind, status and container", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target, { containerId: containerId(77) });
      expect(await resolveSiteContainer(db, siteId("alpha", "web"))).toEqual({
        id,
        targetId: target,
        kind: "production",
        status: "ready",
        containerId: containerId(77),
      });
    });

    test("skips newer deployments that are not ready, not production, stopped or container-less", async () => {
      const target = await site("alpha", "web");
      const live = await deployment(target, {
        readyAt: "2026-12-01T01:00:00.000Z",
      });
      await deployment(target, {
        kind: "preview",
        readyAt: "2026-12-01T05:00:00.000Z",
      });
      await deployment(target, {
        status: "superseded",
        readyAt: "2026-12-01T05:00:00.000Z",
      });
      await deployment(target, {
        status: "failed",
        readyAt: "2026-12-01T05:00:00.000Z",
      });
      await deployment(target, {
        containerId: null,
        readyAt: "2026-12-01T05:00:00.000Z",
      });
      await deployment(target, {
        readyAt: "2026-12-01T05:00:00.000Z",
        stoppedAt: "2026-12-01T06:00:00.000Z",
      });
      await deployment(target, {
        status: "deploying",
        readyAt: null,
        createdAt: "2026-12-01T07:00:00.000Z",
      });
      const resolved = await resolveSiteContainer(db, siteId("alpha", "web"));
      expect(resolved.id).toBe(live);
    });

    test("ignores another site's newer deployment", async () => {
      const target = await site("alpha", "web");
      const other = await site("bravo", "web");
      const live = await deployment(target, {
        readyAt: "2026-12-01T01:00:00.000Z",
      });
      await deployment(other, { readyAt: "2026-12-01T09:00:00.000Z" });
      const resolved = await resolveSiteContainer(db, siteId("alpha", "web"));
      expect(resolved.id).toBe(live);
      expect(resolved.targetId).toBe(target);
    });

    test("answers 409 NO_RUNNING_CONTAINER when the site has no deployment", async () => {
      await site("alpha", "web");
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "web"))),
      ).toEqual({ status: 409, code: "NO_RUNNING_CONTAINER" });
    });

    test("answers 409 NO_RUNNING_CONTAINER when every production deployment is stopped or unfinished", async () => {
      const target = await site("alpha", "web");
      await deployment(target, { stoppedAt: "2026-12-01T06:00:00.000Z" });
      await deployment(target, { status: "building", readyAt: null });
      await deployment(target, { kind: "preview" });
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "web"))),
      ).toEqual({ status: 409, code: "NO_RUNNING_CONTAINER" });
    });

    test("answers 404 SITE_NOT_FOUND for a site that does not exist in its group", async () => {
      await site("alpha", "web");
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "nope"))),
      ).toEqual({ status: 404, code: "SITE_NOT_FOUND" });
    });

    test("answers 404 GROUP_NOT_FOUND for a site in a group that does not exist", async () => {
      await site("alpha", "web");
      expect(
        await failure(resolveSiteContainer(db, siteId("zulu", "web"))),
      ).toEqual({ status: 404, code: "GROUP_NOT_FOUND" });
    });

    test("answers 404 GROUP_NOT_FOUND for a named deployment when the group does not exist", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target);
      expect(
        await failure(resolveSiteContainer(db, siteId("zulu", "web"), id)),
      ).toEqual({ status: 404, code: "GROUP_NOT_FOUND" });
    });

    test("answers 404 SITE_NOT_FOUND for a deleted site, even with a live container", async () => {
      const target = await site("alpha", "gone", { deleted: true });
      await deployment(target);
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "gone"))),
      ).toEqual({ status: 404, code: "SITE_NOT_FOUND" });
    });
  });

  describe("resolveSiteContainer with a deployment", () => {
    test("returns the named deployment even when a newer one is live", async () => {
      const target = await site("alpha", "web");
      const older = await deployment(target, {
        readyAt: "2026-12-01T01:00:00.000Z",
        containerId: containerId(5),
      });
      await deployment(target, { readyAt: "2026-12-01T09:00:00.000Z" });
      const resolved = await resolveSiteContainer(
        db,
        siteId("alpha", "web"),
        older,
      );
      expect(resolved.id).toBe(older);
      expect(resolved.containerId).toBe(containerId(5));
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for another site's deployment", async () => {
      await site("alpha", "web");
      const other = await site("bravo", "web");
      const foreign = await deployment(other);
      expect(
        await failure(
          resolveSiteContainer(db, siteId("alpha", "web"), foreign),
        ),
      ).toEqual({ status: 404, code: "DEPLOYMENT_NOT_FOUND" });
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for a deployment that does not exist", async () => {
      const target = await site("alpha", "web");
      await deployment(target);
      expect(
        await failure(
          resolveSiteContainer(
            db,
            siteId("alpha", "web"),
            "51e70000-9999-4000-8000-000000000999",
          ),
        ),
      ).toEqual({ status: 404, code: "DEPLOYMENT_NOT_FOUND" });
    });

    test("answers 404 SITE_NOT_FOUND for a deleted site's own deployment", async () => {
      const target = await site("alpha", "gone", { deleted: true });
      const id = await deployment(target);
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "gone"), id)),
      ).toEqual({ status: 404, code: "SITE_NOT_FOUND" });
    });

    test("answers 409 NO_RUNNING_CONTAINER for the site's deployment that is not ready", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target, {
        status: "building",
        readyAt: null,
      });
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "web"), id)),
      ).toEqual({ status: 409, code: "NO_RUNNING_CONTAINER" });
    });

    test("answers 409 NO_RUNNING_CONTAINER for the site's deployment that was stopped", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target, {
        stoppedAt: "2026-12-01T06:00:00.000Z",
      });
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "web"), id)),
      ).toEqual({ status: 409, code: "NO_RUNNING_CONTAINER" });
    });

    test("answers 409 NO_RUNNING_CONTAINER for the site's deployment with no container", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target, { containerId: null });
      expect(
        await failure(resolveSiteContainer(db, siteId("alpha", "web"), id)),
      ).toEqual({ status: 409, code: "NO_RUNNING_CONTAINER" });
    });
  });

  describe("loadSiteDeployment", () => {
    test("returns the site's deployment whatever its state", async () => {
      const target = await site("alpha", "web");
      const failed = await deployment(target, {
        status: "failed",
        readyAt: null,
        containerId: null,
      });
      expect(
        await loadSiteDeployment(db, siteId("alpha", "web"), failed),
      ).toEqual({
        id: failed,
        targetId: target,
        kind: "production",
        status: "failed",
        containerId: null,
      });
      const stopped = await deployment(target, {
        kind: "preview",
        stoppedAt: "2026-12-01T06:00:00.000Z",
        containerId: containerId(9),
      });
      const loaded = await loadSiteDeployment(
        db,
        siteId("alpha", "web"),
        stopped,
      );
      expect(loaded.id).toBe(stopped);
      expect(loaded.kind).toBe("preview");
    });

    test("answers 404 DEPLOYMENT_NOT_FOUND for another site's deployment", async () => {
      await site("alpha", "web");
      const other = await site("bravo", "web");
      const foreign = await deployment(other);
      expect(
        await failure(loadSiteDeployment(db, siteId("alpha", "web"), foreign)),
      ).toEqual({ status: 404, code: "DEPLOYMENT_NOT_FOUND" });
    });

    test("answers 404 GROUP_NOT_FOUND when the site's group does not exist", async () => {
      const target = await site("alpha", "web");
      const id = await deployment(target);
      expect(
        await failure(loadSiteDeployment(db, siteId("zulu", "web"), id)),
      ).toEqual({ status: 404, code: "GROUP_NOT_FOUND" });
    });

    test("answers 404 SITE_NOT_FOUND for a missing or deleted site", async () => {
      const target = await site("alpha", "gone", { deleted: true });
      const id = await deployment(target);
      expect(
        await failure(loadSiteDeployment(db, siteId("alpha", "gone"), id)),
      ).toEqual({ status: 404, code: "SITE_NOT_FOUND" });
      expect(
        await failure(loadSiteDeployment(db, siteId("alpha", "none"), id)),
      ).toEqual({ status: 404, code: "SITE_NOT_FOUND" });
    });
  });
});
