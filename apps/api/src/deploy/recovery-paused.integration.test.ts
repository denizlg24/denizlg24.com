import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { createDb, users } from "@repo/cloud-core";
import {
  deployDomains,
  deployEnvironments,
  deployments,
  deployTargets,
  projects,
} from "@repo/cloud-core/db/schema";
import { count, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { ForgeOps } from "./ops";
import { DeployAgentProxy } from "./proxy";
import { deployRoutes } from "./routes";

/**
 * Needs a migrated, disposable database with no deployments in it: the
 * inventory and the republish pass both read every deployment on the host.
 */
const databaseUrl = process.env.CLOUD_DEPLOY_TEST_DATABASE_URL;
const describeDb = databaseUrl ? describe : describe.skip;

const AGENT_TOKEN = "t".repeat(48);
const ZONE = "forge.test";

type DeploymentInsert = typeof deployments.$inferInsert;

const inventorySchema = z.object({
  expected: z.number().int(),
  images: z.array(z.object({ deploymentId: z.string() })),
});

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

interface AgentCall {
  method: string;
  path: string;
}

describeDb("paused targets in disaster recovery", () => {
  const db = createDb(databaseUrl ?? "postgresql://unused", { max: 2 });
  const agentCalls: AgentCall[] = [];
  const projectIds: string[] = [];
  let ownerId = "";

  const agentFetch = Object.assign(
    async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      agentCalls.push({ method: request.method, path });
      if (request.method === "POST" && path.endsWith("/publish-recovery")) {
        const { imageDigest, imageTag } = pinnedImage();
        return Response.json({ reference: imageTag, digest: imageDigest });
      }
      return Response.json(
        { error: { code: "NOT_FOUND", message: path } },
        { status: 404 },
      );
    },
    { preconnect: fetch.preconnect },
  );

  const forge = new ForgeOps({
    db,
    agent: new DeployAgentProxy({
      baseUrl: "http://forge-agent.test:4010",
      token: AGENT_TOKEN,
      fetchImplementation: agentFetch,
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

  async function inventory(): Promise<z.infer<typeof inventorySchema>> {
    const response = await routes.request("/agent/recovery/inventory", {
      headers: { authorization: `Bearer ${AGENT_TOKEN}` },
    });
    expect(response.status).toBe(200);
    return inventorySchema.parse(await response.json());
  }

  function inventoryIds(body: z.infer<typeof inventorySchema>): string[] {
    return body.images.map((image) => image.deploymentId).sort();
  }

  async function seedTarget(options: { paused: boolean }): Promise<string> {
    const label = `paused-${hex(10)}`;
    const [project] = await db
      .insert(projects)
      .values({ name: label, slug: label, ownerId })
      .returning({ id: projects.id });
    if (!project) throw new Error("project insert returned nothing");
    projectIds.push(project.id);
    const [target] = await db
      .insert(deployTargets)
      .values({
        projectId: project.id,
        name: "web",
        repoOwner: "denizlg24",
        repoName: label,
        builder: "dockerfile",
        pausedAt: options.paused ? new Date() : null,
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

  beforeAll(async () => {
    const [existing] = await db.select({ n: count() }).from(deployments);
    if ((existing?.n ?? 0) !== 0) {
      throw new Error(
        "CLOUD_DEPLOY_TEST_DATABASE_URL must point at a disposable database with no deployments",
      );
    }
    const [owner] = await db
      .insert(users)
      .values({ username: `deploy-paused-${hex(10)}`, role: "superuser" })
      .returning({ id: users.id });
    if (!owner) throw new Error("user insert returned nothing");
    ownerId = owner.id;
  });

  afterEach(async () => {
    agentCalls.length = 0;
    if (projectIds.length > 0) {
      await db.delete(projects).where(inArray(projects.id, projectIds));
      projectIds.length = 0;
    }
  });

  afterAll(async () => {
    if (ownerId) await db.delete(users).where(eq(users.id, ownerId));
    await db.$client.end({ timeout: 5 });
  });

  describe("GET /agent/recovery/inventory", () => {
    it("lists an unpaused target's ready production deployment", async () => {
      const live = await seedDeployment(await seedTarget({ paused: false }));

      const body = await inventory();

      expect(inventoryIds(body)).toEqual([live]);
      expect(body.expected).toBe(1);
    });

    it("leaves out a ready production deployment whose target is paused", async () => {
      await seedDeployment(await seedTarget({ paused: true }));

      const body = await inventory();

      expect(body.images).toEqual([]);
      expect(body.expected).toBe(0);
    });

    it("expects exactly the unpaused targets' deployments when paused and unpaused mix", async () => {
      const first = await seedDeployment(await seedTarget({ paused: false }));
      const paused = await seedDeployment(await seedTarget({ paused: true }));
      const second = await seedDeployment(await seedTarget({ paused: false }));

      const body = await inventory();

      expect(inventoryIds(body)).toEqual([first, second].sort());
      expect(inventoryIds(body)).not.toContain(paused);
      expect(body.expected).toBe(2);
    });

    it("never lists non-production or non-ready rows of an unpaused target", async () => {
      const targetId = await seedTarget({ paused: false });
      const [environment] = await db
        .insert(deployEnvironments)
        .values({ targetId, name: "staging", hostname: `s-${hex(12)}.${ZONE}` })
        .returning({ id: deployEnvironments.id });
      if (!environment) throw new Error("environment insert returned nothing");
      await seedDeployment(targetId, { kind: "preview", prNumber: 7 });
      await seedDeployment(targetId, {
        kind: "environment",
        environmentId: environment.id,
      });
      for (const status of [
        "queued",
        "building",
        "deploying",
        "failed",
        "cancelled",
        "superseded",
        "interrupted",
      ] as const) {
        await seedDeployment(targetId, { status });
      }

      const body = await inventory();

      expect(body.images).toEqual([]);
      expect(body.expected).toBe(0);
    });

    it("brings a deployment back once its target is resumed", async () => {
      const targetId = await seedTarget({ paused: true });
      const deploymentId = await seedDeployment(targetId);
      expect((await inventory()).expected).toBe(0);

      await db
        .update(deployTargets)
        .set({ pausedAt: null })
        .where(eq(deployTargets.id, targetId));
      const body = await inventory();

      expect(inventoryIds(body)).toEqual([deploymentId]);
      expect(body.expected).toBe(1);
    });

    it("drops a deployment as soon as its target is paused", async () => {
      const targetId = await seedTarget({ paused: false });
      await seedDeployment(targetId);
      expect((await inventory()).expected).toBe(1);

      await db
        .update(deployTargets)
        .set({ pausedAt: new Date() })
        .where(eq(deployTargets.id, targetId));
      const body = await inventory();

      expect(body.images).toEqual([]);
      expect(body.expected).toBe(0);
    });
  });

  describe("ForgeOps.publishMissingRecoveryImages", () => {
    const unpublished: Partial<DeploymentInsert> = {
      imageTag: "forge/app:abc1234-0000",
      imageDigest: null,
    };

    it("does not count or publish a paused target's deployment with no recovery image", async () => {
      const paused = await seedDeployment(
        await seedTarget({ paused: true }),
        unpublished,
      );

      const report = await forge.publishMissingRecoveryImages({
        maxDeployments: 5,
      });

      expect(report.pending).toBe(0);
      expect(report.published).toEqual([]);
      expect(report.deferred).toBe(0);
      expect(report.failures).toEqual([]);
      expect(agentCalls.filter((call) => call.path.includes(paused))).toEqual(
        [],
      );
      const [row] = await db
        .select({ imageDigest: deployments.imageDigest })
        .from(deployments)
        .where(eq(deployments.id, paused));
      expect(row?.imageDigest).toBeNull();
    });

    it("publishes the unpaused deployment and skips the paused one beside it", async () => {
      const live = await seedDeployment(
        await seedTarget({ paused: false }),
        unpublished,
      );
      const paused = await seedDeployment(
        await seedTarget({ paused: true }),
        unpublished,
      );

      const report = await forge.publishMissingRecoveryImages({
        maxDeployments: 5,
      });

      expect(report.pending).toBe(1);
      expect(report.published.map((entry) => entry.deploymentId)).toEqual([
        live,
      ]);
      expect(report.failures.map((failure) => failure.subject)).not.toContain(
        paused,
      );
      expect(agentCalls.filter((call) => call.path.includes(paused))).toEqual(
        [],
      );
      const [row] = await db
        .select({ imageDigest: deployments.imageDigest })
        .from(deployments)
        .where(eq(deployments.id, paused));
      expect(row?.imageDigest).toBeNull();
    });

    it("spends no batch slot on a paused target's deployment", async () => {
      // Older, so it would be first in line if it were a candidate.
      await seedDeployment(await seedTarget({ paused: true }), {
        ...unpublished,
        createdAt: new Date(Date.now() - 10 * 60 * 60_000),
      });
      const live = await seedDeployment(
        await seedTarget({ paused: false }),
        unpublished,
      );

      const report = await forge.publishMissingRecoveryImages({
        maxDeployments: 1,
      });

      expect(report.pending).toBe(1);
      expect(report.deferred).toBe(0);
      expect(report.published.map((entry) => entry.deploymentId)).toEqual([
        live,
      ]);
    });
  });
});
