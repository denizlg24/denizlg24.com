import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type {
  DeploymentKind,
  DeploymentPhase,
  DeploymentStatus,
  DeploymentStatusUpdate,
} from "@repo/schemas/cloud";
import { eq, sql } from "drizzle-orm";

import { createDb } from "../db";
import {
  type DeploymentRow,
  deployEnvironments,
  deployments,
  deployTargets,
  projects,
  users,
} from "../db/schema";
import {
  claimQueuedDeployment,
  IN_FLIGHT_PHASES,
  recordDeploymentStatusWrite,
  supersedeOlderDeployments,
} from "./deployments";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the deploy, project and user tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const OWNER = "de910000-0000-4000-8000-0000000000ff";
const PROJECT = "de910000-0000-4000-8000-000000000001";
const BASE = Date.parse("2026-12-01T12:00:00.000Z");

let sequence = 0;
function uuid(): string {
  sequence += 1;
  return `de910000-0001-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function hex(length: number): string {
  let out = "";
  while (out.length < length) out += crypto.randomUUID().replaceAll("-", "");
  return out.slice(0, length);
}

interface Seed {
  status: DeploymentStatus;
  phase?: DeploymentPhase | null;
  kind?: DeploymentKind;
  environmentId?: string | null;
  /** Seconds relative to a fixed base; the keeper sits at 0. */
  at: number;
  containerId?: string | null;
}

describeDb("deployment supersede, claim and status writes", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 2,
  });

  async function seedTarget(): Promise<string> {
    const id = uuid();
    await db.insert(deployTargets).values({
      id,
      projectId: PROJECT,
      name: `t-${id.slice(-6)}`,
      repoOwner: "denizlg24",
      repoName: "app",
    });
    return id;
  }

  async function seedEnvironment(targetId: string, name: string) {
    const id = uuid();
    await db.insert(deployEnvironments).values({
      id,
      targetId,
      name,
      hostname: `${name}-${hex(8)}.forge.test`,
    });
    return id;
  }

  async function seed(targetId: string, row: Seed): Promise<string> {
    const id = uuid();
    const kind = row.kind ?? "production";
    await db.insert(deployments).values({
      id,
      targetId,
      kind,
      environmentId: row.environmentId ?? null,
      status: row.status,
      phase: row.phase ?? null,
      gitRef: "refs/heads/main",
      gitSha: hex(40),
      hostname: `d-${hex(12)}.forge.test`,
      memoryReservationMb: 256,
      memoryCeilingMb: 1_024,
      triggeredBy: "git",
      prNumber: kind === "preview" ? 7 : null,
      containerId: row.containerId ?? null,
      readyAt: row.status === "ready" ? new Date(BASE + row.at * 1_000) : null,
      createdAt: new Date(BASE + row.at * 1_000),
    });
    return id;
  }

  async function read(id: string): Promise<DeploymentRow> {
    const [row] = await db
      .select()
      .from(deployments)
      .where(eq(deployments.id, id));
    if (row === undefined) throw new Error(`no deployment ${id}`);
    return row;
  }

  async function statusOf(id: string): Promise<DeploymentStatus> {
    return (await read(id)).status;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployEnvironments}, ${deployTargets}, ${projects}, ${users} CASCADE`,
    );
    await db.insert(users).values({
      id: OWNER,
      username: "deploy-hardening-owner",
      role: "superuser",
    });
    await db.insert(projects).values({
      id: PROJECT,
      name: "Hardening",
      slug: "hardening",
      ownerId: OWNER,
    });
  });

  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployEnvironments}, ${deployTargets} CASCADE`,
    );
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("supersedeOlderDeployments", () => {
    test("retires only older building, deploying and ready rows of the same slot", async () => {
      const target = await seedTarget();
      const keep = await seed(target, { status: "ready", at: 0 });
      const olderBuilding = await seed(target, { status: "building", at: -30 });
      const olderDeploying = await seed(target, {
        status: "deploying",
        at: -20,
      });
      const olderReady = await seed(target, { status: "ready", at: -10 });

      const retired = await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: keep,
      });

      expect(retired.map((row) => row.id).sort()).toEqual(
        [olderBuilding, olderDeploying, olderReady].sort(),
      );
      for (const id of [olderBuilding, olderDeploying, olderReady]) {
        expect(await statusOf(id)).toBe("superseded");
      }
      expect(await statusOf(keep)).toBe("ready");
    });

    test("never touches a queued row, however old", async () => {
      const target = await seedTarget();
      const keep = await seed(target, { status: "ready", at: 0 });
      const queued = await seed(target, { status: "queued", at: -60 });

      const retired = await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: keep,
      });

      expect(retired).toEqual([]);
      expect(await statusOf(queued)).toBe("queued");
    });

    test("never touches a row created after the keeper", async () => {
      const target = await seedTarget();
      const keep = await seed(target, { status: "ready", at: 0 });
      const newer: [DeploymentStatus, string][] = [
        ["queued", await seed(target, { status: "queued", at: 10 })],
        ["building", await seed(target, { status: "building", at: 20 })],
        ["deploying", await seed(target, { status: "deploying", at: 30 })],
        ["ready", await seed(target, { status: "ready", at: 40 })],
      ];

      const retired = await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: keep,
      });

      expect(retired).toEqual([]);
      for (const [status, id] of newer) {
        expect(await statusOf(id)).toBe(status);
      }
    });

    test("leaves a row created at the same instant as the keeper", async () => {
      const target = await seedTarget();
      const keep = await seed(target, { status: "ready", at: 0 });
      const twin = await seed(target, { status: "ready", at: 0 });

      await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: keep,
      });

      expect(await statusOf(twin)).toBe("ready");
    });

    test("leaves finished rows in their own terminal status", async () => {
      const target = await seedTarget();
      const keep = await seed(target, { status: "ready", at: 0 });
      const finished: [DeploymentStatus, string][] = [
        ["failed", await seed(target, { status: "failed", at: -50 })],
        ["cancelled", await seed(target, { status: "cancelled", at: -40 })],
        ["interrupted", await seed(target, { status: "interrupted", at: -30 })],
      ];

      const retired = await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: keep,
      });

      expect(retired).toEqual([]);
      for (const [status, id] of finished) {
        expect(await statusOf(id)).toBe(status);
      }
    });

    test("leaves another target and another kind alone", async () => {
      const target = await seedTarget();
      const other = await seedTarget();
      const keep = await seed(target, { status: "ready", at: 0 });
      const otherTarget = await seed(other, { status: "ready", at: -10 });
      const preview = await seed(target, {
        status: "ready",
        kind: "preview",
        at: -10,
      });

      await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: keep,
      });

      expect(await statusOf(otherTarget)).toBe("ready");
      expect(await statusOf(preview)).toBe("ready");
    });

    test("leaves another environment of the same target alone", async () => {
      const target = await seedTarget();
      const staging = await seedEnvironment(target, "staging");
      const qa = await seedEnvironment(target, "qa");
      const keep = await seed(target, {
        status: "ready",
        kind: "environment",
        environmentId: staging,
        at: 0,
      });
      const olderStaging = await seed(target, {
        status: "ready",
        kind: "environment",
        environmentId: staging,
        at: -10,
      });
      const olderQa = await seed(target, {
        status: "ready",
        kind: "environment",
        environmentId: qa,
        at: -10,
      });

      const retired = await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "environment",
        environmentId: staging,
        keepDeploymentId: keep,
      });

      expect(retired.map((row) => row.id)).toEqual([olderStaging]);
      expect(await statusOf(olderQa)).toBe("ready");
    });

    test("a promote retires every other ready row, older or newer, and nothing else", async () => {
      const target = await seedTarget();
      const keep = await seed(target, { status: "ready", at: 0 });
      const olderReady = await seed(target, { status: "ready", at: -10 });
      const newerReady = await seed(target, { status: "ready", at: 10 });
      const olderBuilding = await seed(target, {
        status: "building",
        at: -20,
      });
      const newerDeploying = await seed(target, {
        status: "deploying",
        at: 20,
      });
      const queued = await seed(target, { status: "queued", at: 30 });

      const retired = await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: keep,
        onlyOlder: false,
      });

      expect(retired.map((row) => row.id).sort()).toEqual(
        [olderReady, newerReady].sort(),
      );
      expect(await statusOf(olderBuilding)).toBe("building");
      expect(await statusOf(newerDeploying)).toBe("deploying");
      expect(await statusOf(queued)).toBe("queued");
      expect(await statusOf(keep)).toBe("ready");
    });
  });

  describe("claimQueuedDeployment", () => {
    test("claims a queued row on an idle target and moves it to building", async () => {
      const target = await seedTarget();
      const queued = await seed(target, { status: "queued", at: 0 });

      const claimed = await claimQueuedDeployment(db);

      expect(claimed?.id).toBe(queued);
      expect(await statusOf(queued)).toBe("building");
    });

    test("is blocked by a building row on the same target", async () => {
      const target = await seedTarget();
      await seed(target, { status: "building", phase: "building", at: -10 });
      const queued = await seed(target, { status: "queued", at: 0 });

      expect(await claimQueuedDeployment(db)).toBeNull();
      expect(await statusOf(queued)).toBe("queued");
    });

    test("is blocked by a deploying row on the same target", async () => {
      const target = await seedTarget();
      await seed(target, { status: "deploying", phase: "starting", at: -10 });
      const queued = await seed(target, { status: "queued", at: 0 });

      expect(await claimQueuedDeployment(db)).toBeNull();
      expect(await statusOf(queued)).toBe("queued");
    });

    test("names exactly the five in-flight phases", () => {
      const expected: DeploymentPhase[] = [
        "building",
        "cloning",
        "health-check",
        "routing",
        "starting",
      ];
      expect([...IN_FLIGHT_PHASES].sort()).toEqual(expected);
    });

    for (const phase of [
      "cloning",
      "building",
      "starting",
      "health-check",
      "routing",
    ] as const) {
      test(`is blocked by a ready row still in phase ${phase}`, async () => {
        const target = await seedTarget();
        await seed(target, { status: "ready", phase, at: -10 });
        const queued = await seed(target, { status: "queued", at: 0 });

        expect(await claimQueuedDeployment(db)).toBeNull();
        expect(await statusOf(queued)).toBe("queued");
      });
    }

    test("is not blocked by a ready row backing up", async () => {
      const target = await seedTarget();
      await seed(target, { status: "ready", phase: "backing-up", at: -10 });
      const queued = await seed(target, { status: "queued", at: 0 });

      expect((await claimQueuedDeployment(db))?.id).toBe(queued);
    });

    test("is not blocked by a ready row with no phase", async () => {
      const target = await seedTarget();
      await seed(target, { status: "ready", phase: null, at: -10 });
      const queued = await seed(target, { status: "queued", at: 0 });

      expect((await claimQueuedDeployment(db))?.id).toBe(queued);
    });

    test("claims another target's row while one target is busy", async () => {
      const busy = await seedTarget();
      const idle = await seedTarget();
      await seed(busy, { status: "building", phase: "building", at: -30 });
      const blocked = await seed(busy, { status: "queued", at: -20 });
      const free = await seed(idle, { status: "queued", at: -10 });

      const claimed = await claimQueuedDeployment(db);

      expect(claimed?.id).toBe(free);
      expect(await statusOf(blocked)).toBe("queued");
    });
  });

  describe("recordDeploymentStatusWrite", () => {
    const ready: DeploymentStatusUpdate = {
      status: "ready",
      phase: "backing-up",
      port: 24_001,
      containerId: "container-abc",
    };

    test("is null for a deployment that does not exist", async () => {
      expect(
        await recordDeploymentStatusWrite(db, uuid(), { status: "building" }),
      ).toBeNull();
    });

    test("reports the status the row had before the write", async () => {
      const target = await seedTarget();
      const id = await seed(target, { status: "building", at: 0 });

      const write = await recordDeploymentStatusWrite(db, id, {
        status: "deploying",
        phase: "starting",
      });

      expect(write?.previousStatus).toBe("building");
      expect(write?.applied).toBe(true);
      expect(write?.row.status).toBe("deploying");
      expect(write?.row.phase).toBe("starting");
    });

    test("sets readyAt on the transition into ready", async () => {
      const target = await seedTarget();
      const id = await seed(target, { status: "deploying", at: 0 });

      const write = await recordDeploymentStatusWrite(db, id, ready);

      expect(write?.previousStatus).toBe("deploying");
      expect(write?.applied).toBe(true);
      expect(write?.row.readyAt).toBeInstanceOf(Date);
      expect((await read(id)).readyAt).toBeInstanceOf(Date);
    });

    test("keeps readyAt on a second ready write", async () => {
      const target = await seedTarget();
      const id = await seed(target, { status: "deploying", at: 0 });
      const first = await recordDeploymentStatusWrite(db, id, ready);
      const readyAt = first?.row.readyAt?.getTime();
      expect(readyAt).toBeNumber();
      await Bun.sleep(20);

      const second = await recordDeploymentStatusWrite(db, id, {
        ...ready,
        phase: null,
        imageTag: `ghcr.io/denizlg24/forge-recovery/app@sha256:${"a".repeat(64)}`,
        imageDigest: `sha256:${"a".repeat(64)}`,
      });

      expect(second?.previousStatus).toBe("ready");
      expect(second?.applied).toBe(true);
      expect(second?.row.readyAt?.getTime()).toBe(readyAt ?? -1);
      expect(second?.row.imageDigest).toBe(`sha256:${"a".repeat(64)}`);
    });

    for (const terminal of [
      "superseded",
      "cancelled",
      "interrupted",
      "failed",
    ] as const) {
      test(`a late ready on a ${terminal} row is not applied and changes nothing`, async () => {
        const target = await seedTarget();
        const id = await seed(target, { status: terminal, at: 0 });
        const before = await read(id);

        const write = await recordDeploymentStatusWrite(db, id, ready);

        expect(write?.applied).toBe(false);
        expect(write?.previousStatus).toBe(terminal);
        expect(await read(id)).toEqual(before);
      });

      test(`a heartbeat on a ${terminal} row is not applied and changes nothing`, async () => {
        const target = await seedTarget();
        const id = await seed(target, { status: terminal, at: 0 });
        const before = await read(id);

        const write = await recordDeploymentStatusWrite(db, id, {
          status: "building",
          phase: "building",
        });

        expect(write?.applied).toBe(false);
        expect(await read(id)).toEqual(before);
      });
    }

    test("a non-terminal report on a ready row is not applied and changes nothing", async () => {
      const target = await seedTarget();
      const id = await seed(target, { status: "ready", at: 0 });
      const before = await read(id);

      const write = await recordDeploymentStatusWrite(db, id, {
        status: "deploying",
        phase: "routing",
      });

      expect(write?.applied).toBe(false);
      expect(write?.previousStatus).toBe("ready");
      expect(await read(id)).toEqual(before);
    });

    test("a failed report after ready still applies", async () => {
      const target = await seedTarget();
      const id = await seed(target, { status: "ready", at: 0 });

      const write = await recordDeploymentStatusWrite(db, id, {
        status: "failed",
        error: "container died after going live",
      });

      expect(write?.applied).toBe(true);
      expect(write?.previousStatus).toBe("ready");
      expect(await statusOf(id)).toBe("failed");
    });
  });

  describe("an older commit backing up beside a newer queued one", () => {
    test("repeated ready writes for the older one never supersede the newer one", async () => {
      const target = await seedTarget();
      const older = await seed(target, {
        status: "ready",
        phase: "backing-up",
        containerId: "container-a",
        at: -60,
      });
      const newer = await seed(target, { status: "queued", at: -30 });

      for (let beat = 0; beat < 3; beat += 1) {
        const write = await recordDeploymentStatusWrite(db, older, {
          status: "ready",
          phase: "backing-up",
          containerId: "container-a",
        });
        expect(write?.previousStatus).toBe("ready");
        // What a caller that ignored the transition would do on each beat.
        await supersedeOlderDeployments(db, {
          targetId: target,
          kind: "production",
          keepDeploymentId: older,
        });
        expect(await statusOf(newer)).toBe("queued");
      }

      // Backing up does not hold the target, so the newer commit gets built.
      expect((await claimQueuedDeployment(db))?.id).toBe(newer);

      await recordDeploymentStatusWrite(db, older, {
        status: "ready",
        phase: null,
        containerId: "container-a",
        imageTag: `ghcr.io/denizlg24/forge-recovery/app@sha256:${"b".repeat(64)}`,
        imageDigest: `sha256:${"b".repeat(64)}`,
      });
      await supersedeOlderDeployments(db, {
        targetId: target,
        kind: "production",
        keepDeploymentId: older,
      });

      expect(await statusOf(newer)).toBe("building");
      expect(await statusOf(older)).toBe("ready");
    });
  });
});
