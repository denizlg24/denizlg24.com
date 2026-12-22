import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type {
  DeployCapacity,
  DeploymentKind,
  DeploymentStatus,
} from "@repo/schemas/cloud";
import { sql } from "drizzle-orm";

import { createDb } from "../db";
import {
  deployEnvironments,
  deployments,
  deployTargets,
  projects,
  rmActivity,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "../db/schema";
import { deployCapacity } from "./capacity";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the registry, project and deploy tables are truncated before every test.
 *
 * Every committed deployment here carries the same reservation as its slot
 * (the target's, or the environment's own), so the expected sums do not
 * depend on which of the two the arithmetic reads.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const PROJECT = "ca9a0000-0000-4000-8000-000000000001";
const OWNER = "ca9a0000-0000-4000-8000-0000000000ff";
const GROUP = "capgroup";
const ALLOCATABLE_MB = 16_384;

const SITE_PROPERTIES = {
  projectSlug: "capacity",
  repository: {
    owner: "denizlg24",
    name: "capacity",
    productionBranch: "main",
  },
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
  return `ca9a0000-${block}-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function hex(length: number): string {
  let out = "";
  while (out.length < length) out += crypto.randomUUID().replaceAll("-", "");
  return out.slice(0, length);
}

function siteResourceId(name: string): string {
  return `/resourceGroups/${GROUP}/providers/Deniz.Web/sites/${name}`;
}

function sum(values: Record<string, number>): number {
  return Object.values(values).reduce((total, mb) => total + mb, 0);
}

describeDb("deployCapacity siteReservationsMb", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  let groupId: string | null = null;

  async function group(): Promise<string> {
    if (groupId !== null) return groupId;
    const id = uuid("0001");
    await db.insert(rmResourceGroups).values({
      id,
      name: GROUP,
      createdBy: "portal",
      lastModifiedBy: "portal",
    });
    groupId = id;
    return id;
  }

  async function target(
    name: string,
    options: { reservationMb: number; paused?: boolean },
  ): Promise<string> {
    const id = uuid("0002");
    await db.insert(deployTargets).values({
      id,
      projectId: PROJECT,
      name,
      repoOwner: "denizlg24",
      repoName: "capacity",
      memoryReservationMb: options.reservationMb,
      pausedAt: options.paused ? new Date("2026-12-01T00:00:00.000Z") : null,
    });
    return id;
  }

  async function siteResource(
    targetId: string,
    name: string,
    options: { deleted?: boolean } = {},
  ): Promise<void> {
    await db.insert(rmResources).values({
      id: uuid("0003"),
      groupId: await group(),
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
  }

  /** A deploy target and its live site resource; returns the target id. */
  async function site(
    name: string,
    options: { reservationMb: number; paused?: boolean },
  ): Promise<string> {
    const id = await target(name, options);
    await siteResource(id, name);
    return id;
  }

  async function environment(
    targetId: string,
    name: string,
    options: { reservationMb: number; paused?: boolean },
  ): Promise<string> {
    const id = uuid("0004");
    await db.insert(deployEnvironments).values({
      id,
      targetId,
      name,
      hostname: `${name}-${hex(8)}.forge.test`,
      memoryReservationMb: options.reservationMb,
      pausedAt: options.paused ? new Date("2026-12-01T00:00:00.000Z") : null,
    });
    return id;
  }

  async function deployment(
    targetId: string,
    options: {
      reservationMb: number;
      status: DeploymentStatus;
      kind?: DeploymentKind;
      environmentId?: string;
      prNumber?: number;
    },
  ): Promise<void> {
    const kind = options.kind ?? "production";
    await db.insert(deployments).values({
      id: uuid("0005"),
      targetId,
      kind,
      environmentId: options.environmentId ?? null,
      status: options.status,
      gitRef: "refs/heads/main",
      gitSha: hex(40),
      hostname: `d-${hex(12)}.forge.test`,
      memoryReservationMb: options.reservationMb,
      memoryCeilingMb: options.reservationMb * 4,
      triggeredBy: "git",
      prNumber: kind === "preview" ? (options.prNumber ?? 7) : null,
      readyAt:
        options.status === "ready"
          ? new Date("2026-12-02T00:00:00.000Z")
          : null,
    });
  }

  async function capacity(): Promise<DeployCapacity> {
    return await deployCapacity(db, ALLOCATABLE_MB);
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
  });

  beforeEach(async () => {
    groupId = null;
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployEnvironments}, ${deployTargets}, ${projects}, ${rmActivity}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${users} CASCADE`,
    );
    await db.insert(users).values({
      id: OWNER,
      email: "capacity-owner@example.com",
      passwordHash: "not-a-real-hash",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      username: "capacity-owner",
    });
    await db.insert(projects).values({
      id: PROJECT,
      name: "Capacity",
      slug: "capacity",
      ownerId: OWNER,
    });
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  test("nothing committed is an empty breakdown", async () => {
    const result = await capacity();
    expect(result.committedMb).toBe(0);
    expect(result.siteReservationsMb).toEqual({});
  });

  test("sites whose deployments all ended hold nothing and are absent", async () => {
    const web = await site("web", { reservationMb: 512 });
    for (const status of [
      "failed",
      "cancelled",
      "superseded",
      "interrupted",
    ] as const) {
      await deployment(web, { reservationMb: 512, status });
    }
    const result = await capacity();
    expect(result.committedMb).toBe(0);
    expect(result.siteReservationsMb).toEqual({});
  });

  test("a site with one ready production slot reports that slot's reservation", async () => {
    const web = await site("web", { reservationMb: 512 });
    await deployment(web, { reservationMb: 512, status: "ready" });
    expect((await capacity()).siteReservationsMb).toEqual({
      [siteResourceId("web")]: 512,
    });
  });

  test("production, preview and custom-environment slots of one site add together", async () => {
    const web = await site("web", { reservationMb: 512 });
    const staging = await environment(web, "staging", { reservationMb: 256 });
    await deployment(web, { reservationMb: 512, status: "ready" });
    await deployment(web, {
      reservationMb: 512,
      status: "building",
      kind: "preview",
    });
    await deployment(web, {
      reservationMb: 256,
      status: "ready",
      kind: "environment",
      environmentId: staging,
    });
    expect((await capacity()).siteReservationsMb).toEqual({
      [siteResourceId("web")]: 1_280,
    });
  });

  test("queued, building and deploying slots count as committed for their site", async () => {
    const queued = await site("queued", { reservationMb: 128 });
    const building = await site("building", { reservationMb: 192 });
    const deploying = await site("deploying", { reservationMb: 384 });
    await deployment(queued, { reservationMb: 128, status: "queued" });
    await deployment(building, { reservationMb: 192, status: "building" });
    await deployment(deploying, { reservationMb: 384, status: "deploying" });
    expect((await capacity()).siteReservationsMb).toEqual({
      [siteResourceId("queued")]: 128,
      [siteResourceId("building")]: 192,
      [siteResourceId("deploying")]: 384,
    });
  });

  test("a redeploy in one slot is charged once, not once per deployment", async () => {
    const web = await site("web", { reservationMb: 512 });
    await deployment(web, { reservationMb: 512, status: "ready" });
    await deployment(web, { reservationMb: 512, status: "queued" });
    expect((await capacity()).siteReservationsMb).toEqual({
      [siteResourceId("web")]: 512,
    });
  });

  test("a paused target is absent", async () => {
    const paused = await site("paused", { reservationMb: 1_024, paused: true });
    await deployment(paused, { reservationMb: 1_024, status: "ready" });
    const live = await site("live", { reservationMb: 256 });
    await deployment(live, { reservationMb: 256, status: "ready" });
    const result = await capacity();
    expect(result.siteReservationsMb).toEqual({
      [siteResourceId("live")]: 256,
    });
  });

  test("a paused environment's slot is left out of its site's sum", async () => {
    const web = await site("web", { reservationMb: 768 });
    const asleep = await environment(web, "asleep", {
      reservationMb: 128,
      paused: true,
    });
    await deployment(web, { reservationMb: 768, status: "ready" });
    await deployment(web, {
      reservationMb: 128,
      status: "ready",
      kind: "environment",
      environmentId: asleep,
    });
    expect((await capacity()).siteReservationsMb).toEqual({
      [siteResourceId("web")]: 768,
    });
  });

  test("a site whose only committed slot is a paused environment is absent", async () => {
    const web = await site("web", { reservationMb: 768 });
    const asleep = await environment(web, "asleep", {
      reservationMb: 128,
      paused: true,
    });
    await deployment(web, {
      reservationMb: 128,
      status: "ready",
      kind: "environment",
      environmentId: asleep,
    });
    expect((await capacity()).siteReservationsMb).toEqual({});
  });

  test("a committed target without a site resource is absent but still committed", async () => {
    const bare = await target("bare", { reservationMb: 384 });
    await deployment(bare, { reservationMb: 384, status: "queued" });
    const result = await capacity();
    expect(result.siteReservationsMb).toEqual({});
    expect(result.committedMb).toBe(384);
  });

  test("a target whose site resource is soft-deleted is absent", async () => {
    const gone = await target("gone", { reservationMb: 640 });
    await siteResource(gone, "gone", { deleted: true });
    await deployment(gone, { reservationMb: 640, status: "ready" });
    const result = await capacity();
    expect(result.siteReservationsMb).toEqual({});
    expect(result.committedMb).toBe(640);
  });

  test("with every committed target registered, the breakdown sums to committedMb", async () => {
    const a = await site("alpha", { reservationMb: 512 });
    const b = await site("bravo", { reservationMb: 256 });
    const env = await environment(b, "staging", { reservationMb: 192 });
    await deployment(a, { reservationMb: 512, status: "ready" });
    await deployment(b, { reservationMb: 256, status: "deploying" });
    await deployment(b, {
      reservationMb: 192,
      status: "ready",
      kind: "environment",
      environmentId: env,
    });
    const result = await capacity();
    expect(result.siteReservationsMb).toEqual({
      [siteResourceId("alpha")]: 512,
      [siteResourceId("bravo")]: 448,
    });
    expect(result.committedMb).toBe(960);
    expect(sum(result.siteReservationsMb ?? {})).toBe(result.committedMb);
  });

  test("a realistic host: only live, unpaused, registered sites appear and never exceed committedMb", async () => {
    const alpha = await site("alpha", { reservationMb: 512 });
    const alphaStaging = await environment(alpha, "staging", {
      reservationMb: 256,
    });
    await deployment(alpha, { reservationMb: 512, status: "ready" });
    await deployment(alpha, {
      reservationMb: 512,
      status: "building",
      kind: "preview",
    });
    await deployment(alpha, {
      reservationMb: 256,
      status: "ready",
      kind: "environment",
      environmentId: alphaStaging,
    });

    const bravo = await site("bravo", { reservationMb: 1_024, paused: true });
    await deployment(bravo, { reservationMb: 1_024, status: "ready" });

    const charlie = await site("charlie", { reservationMb: 768 });
    const charlieAsleep = await environment(charlie, "asleep", {
      reservationMb: 128,
      paused: true,
    });
    await deployment(charlie, { reservationMb: 768, status: "ready" });
    await deployment(charlie, {
      reservationMb: 128,
      status: "ready",
      kind: "environment",
      environmentId: charlieAsleep,
    });

    const delta = await target("delta", { reservationMb: 384 });
    await deployment(delta, { reservationMb: 384, status: "queued" });

    const echo = await target("echo", { reservationMb: 640 });
    await siteResource(echo, "echo", { deleted: true });
    await deployment(echo, { reservationMb: 640, status: "ready" });

    const foxtrot = await site("foxtrot", { reservationMb: 300 });
    await deployment(foxtrot, { reservationMb: 300, status: "failed" });

    const result = await capacity();
    expect(result.siteReservationsMb).toEqual({
      [siteResourceId("alpha")]: 1_280,
      [siteResourceId("charlie")]: 768,
    });
    expect(result.committedMb).toBe(1_280 + 768 + 384 + 640);
    expect(sum(result.siteReservationsMb ?? {})).toBeLessThanOrEqual(
      result.committedMb,
    );
  });
});
