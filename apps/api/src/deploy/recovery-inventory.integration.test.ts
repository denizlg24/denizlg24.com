import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createDb } from "@repo/cloud-core";
import {
  deployDomains,
  deployEnvironments,
  deployments,
  deployTargets,
  projects,
  users,
} from "@repo/cloud-core/db/schema";
import type { DeploymentPhase } from "@repo/schemas/cloud";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { ForgeOps } from "./ops";
import { DeployAgentProxy } from "./proxy";
import { deployRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the deploy, project and user tables are truncated before every test, since
 * the inventory reads every deployment on the host.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const AGENT_TOKEN = "i".repeat(48);
const ZONE = "forge.test";

type DeploymentInsert = typeof deployments.$inferInsert;

const inventorySchema = z.object({
  expected: z.number().int(),
  images: z.array(z.object({ deploymentId: z.string(), targetId: z.string() })),
  transitioning: z.array(
    z.object({ deploymentId: z.string(), targetId: z.string() }),
  ),
});
type Inventory = z.infer<typeof inventorySchema>;

const IN_FLIGHT: readonly DeploymentPhase[] = [
  "cloning",
  "building",
  "starting",
  "health-check",
  "routing",
];

function hex(length: number): string {
  let out = "";
  while (out.length < length) out += crypto.randomUUID().replaceAll("-", "");
  return out.slice(0, length);
}

function pinnedImage(): { imageTag: string; imageDigest: string } {
  const imageDigest = `sha256:${hex(64)}`;
  return {
    imageTag: `ghcr.io/denizlg24/forge-recovery/app@${imageDigest}`,
    imageDigest,
  };
}

describeDb("GET /agent/recovery/inventory: images and transitions", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 2,
  });
  let ownerId = "";

  const unusedFetch = Object.assign(
    async (): Promise<Response> =>
      Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }),
    { preconnect: fetch.preconnect },
  );

  const forge = new ForgeOps({
    db,
    agent: new DeployAgentProxy({
      baseUrl: "http://forge-agent.test:4010",
      token: AGENT_TOKEN,
      fetchImplementation: unusedFetch,
    }),
    dns: null,
    customHostnames: null,
    zoneName: ZONE,
    github: null,
  });

  const routes = deployRoutes({
    db,
    forge,
    github: null,
    githubAppSlug: null,
    envoyEnv: null,
    agentToken: AGENT_TOKEN,
    envEncryptionKey: "test-deploy-environment-encryption-key",
    kms: null,
    databaseEncryptionSecret: "test-database-encryption-secret-32-characters",
    databaseHosts: {
      postgresInternal: "postgres",
      postgresExternal: "postgres.test",
      mongodbInternal: "mongodb",
      mongodbExternal: "mongodb.test",
      redisInternal: "redis",
      redisExternal: "redis.test",
    },
    meilisearchUrl: "https://search.test",
    s3Endpoint: "https://s3.test/v2",
    s3Region: "eu-west-1",
    s3CredentialEncryptionKey: "test-s3-credential-encryption-key",
    storage: {
      ensureProjectRoot: async () => {
        throw new Error("storage is not part of this test");
      },
    },
    provisioners: new Map(),
    meili: {
      createKey: async () => {
        throw new Error("search keys are not part of this test");
      },
      deleteKey: async () => {
        throw new Error("search keys are not part of this test");
      },
    },
  });

  async function inventory(): Promise<Inventory> {
    const response = await routes.request("/agent/recovery/inventory", {
      headers: { authorization: `Bearer ${AGENT_TOKEN}` },
    });
    expect(response.status).toBe(200);
    return inventorySchema.parse(await response.json());
  }

  const imageIds = (body: Inventory) =>
    body.images.map((image) => image.deploymentId).sort();
  const movingIds = (body: Inventory) =>
    body.transitioning.map((entry) => entry.deploymentId).sort();

  async function seedTarget(options: { paused?: boolean } = {}) {
    const label = `inv-${hex(10)}`;
    const [project] = await db
      .insert(projects)
      .values({ name: label, slug: label, ownerId })
      .returning({ id: projects.id });
    if (!project) throw new Error("project insert returned nothing");
    const [target] = await db
      .insert(deployTargets)
      .values({
        projectId: project.id,
        name: "web",
        repoOwner: "denizlg24",
        repoName: label,
        builder: "dockerfile",
        pausedAt: options.paused === true ? new Date() : null,
      })
      .returning({ id: deployTargets.id });
    if (!target) throw new Error("target insert returned nothing");
    await db.insert(deployDomains).values({
      targetId: target.id,
      hostname: `${label}.${ZONE}`,
      mode: "zone_record",
      origin: "generated",
      isPrimary: true,
      status: "active",
    });
    return target.id;
  }

  /** A live production deployment by default, archived and serving. */
  async function seedDeployment(
    targetId: string,
    overrides: Partial<DeploymentInsert> = {},
  ): Promise<string> {
    const [row] = await db
      .insert(deployments)
      .values({
        targetId,
        kind: "production",
        status: "ready",
        phase: null,
        gitRef: "main",
        gitSha: hex(40),
        hostname: `d-${hex(12)}.${ZONE}`,
        port: 3000,
        ...pinnedImage(),
        resolvedBuilder: "dockerfile",
        containerId: hex(64),
        imageSizeBytes: 123_456_789,
        memoryReservationMb: 256,
        memoryCeilingMb: 512,
        triggeredBy: "git",
        readyAt: new Date(Date.now() - 60 * 60_000),
        createdAt: new Date(Date.now() - 2 * 60 * 60_000),
        ...overrides,
      })
      .returning({ id: deployments.id });
    if (!row) throw new Error("deployment insert returned nothing");
    return row.id;
  }

  /** The state of a run that has a container but no archive yet. */
  const unarchived: Partial<DeploymentInsert> = {
    imageTag: "forge/app:abc1234-0000",
    imageDigest: null,
  };

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
  });

  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployDomains}, ${deployEnvironments}, ${deployTargets}, ${projects}, ${users} CASCADE`,
    );
    const [owner] = await db
      .insert(users)
      .values({ username: `inventory-${hex(10)}`, role: "superuser" })
      .returning({ id: users.id });
    if (!owner) throw new Error("user insert returned nothing");
    ownerId = owner.id;
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  test("a ready row with no phase is an image only", async () => {
    const target = await seedTarget();
    const id = await seedDeployment(target);

    const body = await inventory();

    expect(imageIds(body)).toEqual([id]);
    expect(body.transitioning).toEqual([]);
  });

  test("a ready row backing up is an image only", async () => {
    const target = await seedTarget();
    const id = await seedDeployment(target, {
      phase: "backing-up",
      ...unarchived,
    });

    const body = await inventory();

    expect(imageIds(body)).toEqual([id]);
    expect(body.transitioning).toEqual([]);
  });

  test("a deploying production row is transitioning", async () => {
    const target = await seedTarget();
    const id = await seedDeployment(target, {
      status: "deploying",
      phase: "health-check",
      readyAt: null,
      ...unarchived,
    });

    const body = await inventory();

    expect(body.transitioning).toEqual([
      { deploymentId: id, targetId: target },
    ]);
    expect(imageIds(body)).not.toContain(id);
  });

  test("a building production row that already has a container is transitioning", async () => {
    const target = await seedTarget();
    const id = await seedDeployment(target, {
      status: "building",
      phase: "building",
      readyAt: null,
      ...unarchived,
    });

    const body = await inventory();

    expect(body.transitioning).toEqual([
      { deploymentId: id, targetId: target },
    ]);
    expect(imageIds(body)).not.toContain(id);
  });

  test("a building production row without a container is neither", async () => {
    const target = await seedTarget();
    const id = await seedDeployment(target, {
      status: "building",
      phase: "cloning",
      containerId: null,
      port: null,
      readyAt: null,
      ...unarchived,
    });

    const body = await inventory();

    expect(movingIds(body)).not.toContain(id);
    expect(imageIds(body)).not.toContain(id);
  });

  for (const phase of IN_FLIGHT) {
    test(`a ready production row still in phase ${phase} is transitioning`, async () => {
      const target = await seedTarget();
      const id = await seedDeployment(target, { phase, ...unarchived });

      const body = await inventory();

      expect(body.transitioning).toEqual([
        { deploymentId: id, targetId: target },
      ]);
    });
  }

  test("a new run beside the live one lists the live image and the moving run", async () => {
    const target = await seedTarget();
    const live = await seedDeployment(target);
    const next = await seedDeployment(target, {
      status: "deploying",
      phase: "starting",
      readyAt: null,
      createdAt: new Date(),
      ...unarchived,
    });

    const body = await inventory();

    expect(body.images).toEqual([
      { ...body.images[0], deploymentId: live, targetId: target },
    ]);
    expect(body.transitioning).toEqual([
      { deploymentId: next, targetId: target },
    ]);
  });

  test("a paused target's rows are in neither list", async () => {
    const target = await seedTarget({ paused: true });
    await seedDeployment(target);
    await seedDeployment(target, {
      status: "deploying",
      phase: "health-check",
      readyAt: null,
      ...unarchived,
    });
    await seedDeployment(target, { phase: "routing", ...unarchived });
    await seedDeployment(target, {
      status: "building",
      phase: "building",
      readyAt: null,
      ...unarchived,
    });

    const body = await inventory();

    expect(body.images).toEqual([]);
    expect(body.transitioning).toEqual([]);
    expect(body.expected).toBe(0);
  });

  test("non-production rows are in neither list", async () => {
    const target = await seedTarget();
    const [environment] = await db
      .insert(deployEnvironments)
      .values({
        targetId: target,
        name: "staging",
        hostname: `s-${hex(12)}.${ZONE}`,
      })
      .returning({ id: deployEnvironments.id });
    if (!environment) throw new Error("environment insert returned nothing");
    await seedDeployment(target, { kind: "preview", prNumber: 7 });
    await seedDeployment(target, {
      kind: "preview",
      prNumber: 8,
      status: "deploying",
      phase: "starting",
      readyAt: null,
      ...unarchived,
    });
    await seedDeployment(target, {
      kind: "environment",
      environmentId: environment.id,
    });
    await seedDeployment(target, {
      kind: "environment",
      environmentId: environment.id,
      status: "building",
      phase: "building",
      readyAt: null,
      ...unarchived,
    });

    const body = await inventory();

    expect(body.images).toEqual([]);
    expect(body.transitioning).toEqual([]);
    expect(body.expected).toBe(0);
  });

  test("finished and queued production rows are in neither list", async () => {
    const target = await seedTarget();
    for (const status of [
      "queued",
      "failed",
      "cancelled",
      "superseded",
      "interrupted",
    ] as const) {
      await seedDeployment(target, { status, phase: null, readyAt: null });
    }

    const body = await inventory();

    expect(body.images).toEqual([]);
    expect(body.transitioning).toEqual([]);
  });

  test("every image carries its own row's target, and expected counts the images", async () => {
    const first = await seedTarget();
    const second = await seedTarget();
    const third = await seedTarget();
    const a = await seedDeployment(first);
    const b = await seedDeployment(second, {
      phase: "backing-up",
      ...unarchived,
    });
    await seedDeployment(third, {
      status: "deploying",
      phase: "health-check",
      readyAt: null,
      ...unarchived,
    });

    const body = await inventory();

    const byId = new Map(
      body.images.map((image) => [image.deploymentId, image.targetId]),
    );
    expect(byId.get(a)).toBe(first);
    expect(byId.get(b)).toBe(second);
    expect(body.images).toHaveLength(2);
    expect(body.expected).toBe(body.images.length);
  });
});
