import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  createProvisionerRegistry,
  type PeekableRateLimitStore,
  type Provisioner,
  type RateLimitDecision,
  type SearchKeyClient,
} from "@repo/cloud-core";
import {
  type DeployTargetRow,
  deployDomains,
  deployTargets,
  type Folder,
  folders,
  projects,
  resourceConnections,
  resources,
  users,
} from "@repo/cloud-core/db/schema";
import { updateDeployTarget } from "@repo/cloud-core/deploy";
import {
  apiErrorResponseSchema,
  type DbType,
  type DeployTarget,
  deployDomainSchema,
  deployTargetSchema,
  MEMORY_BURST_MULTIPLIER,
} from "@repo/schemas/cloud";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeOps } from "./ops";
import { DeployAgentProxy } from "./proxy";
import { deployRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, project, deploy and legacy resource tables are truncated.
 *
 * Pins the Forge target routes (create, patch, delete) and the shared
 * `updateDeployTarget` rules they apply. The deploy agent is a fetch stub
 * behind the real proxy; Cloudflare and GitHub are absent.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const ZONE = "denizlg24.com";

type ProvisionTarget = Parameters<Provisioner["provision"]>[0];
type DeprovisionTarget = Parameters<Provisioner["deprovision"]>[0];

class IdleProvisioner implements Provisioner {
  constructor(readonly type: DbType) {}

  async provision(_target: ProvisionTarget): Promise<void> {}

  async deprovision(_target: DeprovisionTarget): Promise<void> {}
}

const idleSearch: SearchKeyClient = {
  async createKey() {
    return { key: "unused-key", uid: crypto.randomUUID() };
  },
  async deleteKey() {
    return {};
  },
};

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

function agentFetch(): typeof fetch {
  const handler = async (
    _input: RequestInfo | URL,
    _init?: RequestInit,
  ): Promise<Response> => Response.json({});
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

const createdSchema = z.object({
  data: deployTargetSchema,
  warning: z.string().optional(),
});
const targetEnvelopeSchema = z.object({ data: deployTargetSchema });
const deletedSchema = z.object({ data: z.object({ id: z.uuid() }) });
const domainListSchema = z.object({ data: z.array(deployDomainSchema) });

function config(target: DeployTarget) {
  return {
    name: target.name,
    repoOwner: target.repoOwner,
    repoName: target.repoName,
    productionBranch: target.productionBranch,
    rootDirectory: target.rootDirectory,
    framework: target.framework,
    builder: target.builder,
    runtime: target.runtime,
    runtimeVersion: target.runtimeVersion,
    healthPath: target.healthPath,
    memoryReservationMb: target.memoryReservationMb,
    memoryLimitMb: target.memoryLimitMb,
    memoryCeilingMb: target.memoryCeilingMb,
    cpuLimit: target.cpuLimit,
    autoDeploy: target.autoDeploy,
    previewDeploys: target.previewDeploys,
  };
}

describeDb("Forge /api/deploy/targets create, patch and delete", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 4,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [],
  });
  const forgeOps = new ForgeOps({
    db,
    agent: new DeployAgentProxy({
      baseUrl: "http://forge-agent.test:4010",
      token: "a".repeat(48),
      fetchImplementation: agentFetch(),
    }),
    dns: null,
    customHostnames: null,
    zoneName: ZONE,
    github: null,
  });

  async function ensureProjectRoot(project: {
    slug: string;
    ownerId: string;
  }): Promise<Folder> {
    const [folder] = await db
      .insert(folders)
      .values({
        ownerId: project.ownerId,
        path: `/projects/${project.slug}-${crypto.randomUUID()}`,
        name: project.slug,
      })
      .returning();
    if (folder === undefined) throw new Error("no folder");
    return folder;
  }

  const deploy = deployRoutes({
    db,
    forge: forgeOps,
    github: null,
    githubAppSlug: null,
    envoyEnv: null,
    agentToken: "b".repeat(48),
    envEncryptionKey: "targets-test-env-encryption-key-32-bytes!!",
    kms: null,
    databaseEncryptionSecret: "targets-test-database-encryption-secret",
    databaseHosts: {
      postgresInternal: "postgres:5432",
      postgresExternal: "pg.denizlg24.test:5433",
      mongodbInternal: "mongodb:27017",
      mongodbExternal: "mongo.denizlg24.test:27018",
      redisInternal: "redis:6379",
      redisExternal: "redis.denizlg24.test:6380",
    },
    meilisearchUrl: "https://search.denizlg24.test",
    s3Endpoint: "https://api.denizlg24.test",
    s3Region: "eu-west-1",
    s3CredentialEncryptionKey: "targets-test-s3-credential-key-32-bytes!!",
    storage: { ensureProjectRoot },
    provisioners: createProvisionerRegistry([
      new IdleProvisioner("postgres"),
      new IdleProvisioner("mongodb"),
      new IdleProvisioner("redis"),
    ]),
    meili: idleSearch,
  });

  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    deploy,
  });

  let cookie = "";
  let ownerId = "";
  const projectIds = new Map<string, string>();

  async function seedOwner(username: string): Promise<void> {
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
    cookie = cookieHeader(signIn.headers);
    ownerId = id;
  }

  async function seedProject(slug: string): Promise<void> {
    const [project] = await db
      .insert(projects)
      .values({ name: slug, slug, ownerId })
      .returning({ id: projects.id });
    if (project === undefined) throw new Error(`no project ${slug}`);
    projectIds.set(slug, project.id);
  }

  function projectId(slug: string): string {
    const id = projectIds.get(slug);
    if (id === undefined) throw new Error(`no seeded project ${slug}`);
    return id;
  }

  async function request(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<Response> {
    const headers: Record<string, string> = { cookie };
    if (body !== undefined) headers["content-type"] = "application/json";
    return await app.request(`${API}/api/deploy${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function create(body: Record<string, unknown>): Promise<DeployTarget> {
    const response = await request("/targets", "POST", body);
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("201 ");
    return createdSchema.parse(JSON.parse(text)).data;
  }

  async function read(id: string): Promise<DeployTarget> {
    const response = await request(`/targets/${id}`);
    expect(response.status).toBe(200);
    return targetEnvelopeSchema.parse(await response.json()).data;
  }

  async function patch(id: string, body: Record<string, unknown>) {
    return await request(`/targets/${id}`, "PATCH", body);
  }

  async function domains(id: string) {
    const response = await request(`/targets/${id}/domains`);
    expect(response.status).toBe(200);
    return domainListSchema.parse(await response.json()).data;
  }

  async function row(id: string): Promise<DeployTargetRow> {
    const [target] = await db
      .select()
      .from(deployTargets)
      .where(eq(deployTargets.id, id));
    if (target === undefined) throw new Error(`no target row ${id}`);
    return target;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployDomains}, ${deployTargets}, ${resourceConnections}, ${resources}, ${projects}, ${folders}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    await seedOwner("targets-owner");
    for (const slug of [
      "tgt-alpha",
      "tgt-bravo",
      "tgt-web",
      "tgt-patch",
      "tgt-del",
      "tgt-same",
      "tgt-dup",
      "tgt-refuse",
    ]) {
      await seedProject(slug);
    }
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("POST /targets", () => {
    test("creates a target with the schema defaults for every field left out", async () => {
      const target = await create({
        projectId: projectId("tgt-alpha"),
        name: "alpha-app",
        repoOwner: "denizlg24",
        repoName: "alpha",
      });
      expect(target.projectId).toBe(projectId("tgt-alpha"));
      expect(target.projectSlug).toBe("tgt-alpha");
      expect(config(target)).toEqual({
        name: "alpha-app",
        repoOwner: "denizlg24",
        repoName: "alpha",
        productionBranch: "main",
        rootDirectory: null,
        framework: null,
        builder: "auto",
        runtime: null,
        runtimeVersion: null,
        healthPath: "/",
        memoryReservationMb: 256,
        memoryLimitMb: null,
        memoryCeilingMb: 256 * MEMORY_BURST_MULTIPLIER,
        cpuLimit: 10,
        autoDeploy: true,
        previewDeploys: true,
      });
      expect(target.pausedAt).toBeNull();
      expect((await read(target.id)).id).toBe(target.id);
    });

    test("without a hostname, a target named web gets the project slug as its generated primary domain", async () => {
      const target = await create({
        projectId: projectId("tgt-web"),
        name: "web",
        repoOwner: "denizlg24",
        repoName: "site",
      });
      const rows = await domains(target.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.hostname).toBe(`tgt-web.${ZONE}`);
      expect(rows[0]?.origin).toBe("generated");
      expect(rows[0]?.isPrimary).toBe(true);
      expect(target.primaryHostname).toBe(`tgt-web.${ZONE}`);
    });

    test("without a hostname, any other target name gets <projectSlug>-<targetName> as its generated primary domain", async () => {
      const target = await create({
        projectId: projectId("tgt-bravo"),
        name: "bravo-app",
        repoOwner: "denizlg24",
        repoName: "bravo",
      });
      const rows = await domains(target.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.hostname).toBe(`tgt-bravo-bravo-app.${ZONE}`);
      expect(rows[0]?.origin).toBe("generated");
      expect(rows[0]?.isPrimary).toBe(true);
      expect(target.primaryHostname).toBe(`tgt-bravo-bravo-app.${ZONE}`);
    });

    test("a target named after its project slug gets <slug>.<zone> as its generated domain", async () => {
      const target = await create({
        projectId: projectId("tgt-same"),
        name: "tgt-same",
        repoOwner: "denizlg24",
        repoName: "same",
      });
      const rows = await domains(target.id);
      expect(rows.map((domain) => domain.hostname)).toEqual([
        `tgt-same.${ZONE}`,
      ]);
      expect(rows[0]?.origin).toBe("generated");
      expect(target.primaryHostname).toBe(`tgt-same.${ZONE}`);
    });

    test("when the bare <slug>.<zone> is taken, a target named after its slug falls back to <slug>-<name>", async () => {
      const first = await create({
        projectId: projectId("tgt-dup"),
        name: "web",
        repoOwner: "denizlg24",
        repoName: "dup-web",
      });
      expect(
        (await domains(first.id)).map((domain) => domain.hostname),
      ).toEqual([`tgt-dup.${ZONE}`]);

      const second = await create({
        projectId: projectId("tgt-dup"),
        name: "tgt-dup",
        repoOwner: "denizlg24",
        repoName: "dup-same",
      });
      expect(
        (await domains(second.id)).map((domain) => domain.hostname),
      ).toEqual([`tgt-dup-tgt-dup.${ZONE}`]);
    });

    test("a hostname label becomes the generated primary domain", async () => {
      const target = await create({
        projectId: projectId("tgt-alpha"),
        name: "labelled-app",
        repoOwner: "denizlg24",
        repoName: "labelled",
        hostname: "labelled-app",
      });
      const rows = await domains(target.id);
      expect(rows.map((domain) => domain.hostname)).toEqual([
        `labelled-app.${ZONE}`,
      ]);
    });

    test("a reservation below 64 MB is a 400 and creates nothing", async () => {
      const before = await db
        .select({ id: deployTargets.id })
        .from(deployTargets);
      const response = await request("/targets", "POST", {
        projectId: projectId("tgt-alpha"),
        name: "tiny-app",
        repoOwner: "denizlg24",
        repoName: "tiny",
        memoryReservationMb: 32,
      });
      expect(response.status).toBe(400);
      const after = await db
        .select({ id: deployTargets.id })
        .from(deployTargets);
      expect(after).toHaveLength(before.length);
    });

    test("a ceiling below the reservation is a 400", async () => {
      const response = await request("/targets", "POST", {
        projectId: projectId("tgt-alpha"),
        name: "squeezed-app",
        repoOwner: "denizlg24",
        repoName: "squeezed",
        memoryReservationMb: 1024,
        memoryLimitMb: 512,
      });
      expect(response.status).toBe(400);
    });

    test("an uppercase name is a 400", async () => {
      const response = await request("/targets", "POST", {
        projectId: projectId("tgt-alpha"),
        name: "Alpha-App",
        repoOwner: "denizlg24",
        repoName: "alpha",
      });
      expect(response.status).toBe(400);
    });

    test("naming both projectId and project is a 400", async () => {
      const response = await request("/targets", "POST", {
        projectId: projectId("tgt-alpha"),
        project: { name: "Both", slug: "tgt-both" },
        name: "both-app",
        repoOwner: "denizlg24",
        repoName: "both",
      });
      expect(response.status).toBe(400);
    });

    test("a second target with the same name in the same project is refused", async () => {
      const response = await request("/targets", "POST", {
        projectId: projectId("tgt-alpha"),
        name: "alpha-app",
        repoOwner: "denizlg24",
        repoName: "alpha-two",
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });

  describe("PATCH /targets/:id", () => {
    let id = "";

    beforeAll(async () => {
      id = (
        await create({
          projectId: projectId("tgt-patch"),
          name: "patch-app",
          repoOwner: "denizlg24",
          repoName: "patch",
        })
      ).id;
    });

    test("applies the sent fields and answers the updated target", async () => {
      const response = await patch(id, {
        rootDirectory: "apps/web",
        framework: "nextjs",
        builder: "dockerfile",
        runtime: "node",
        runtimeVersion: "24",
        healthPath: "/healthz",
        memoryReservationMb: 512,
        memoryLimitMb: 1536,
        cpuLimit: 4,
        autoDeploy: false,
        previewDeploys: false,
        productionBranch: "release",
      });
      expect(response.status).toBe(200);
      const body = targetEnvelopeSchema.parse(await response.json()).data;
      expect(config(body)).toEqual({
        name: "patch-app",
        repoOwner: "denizlg24",
        repoName: "patch",
        productionBranch: "release",
        rootDirectory: "apps/web",
        framework: "nextjs",
        builder: "dockerfile",
        runtime: "node",
        runtimeVersion: "24",
        healthPath: "/healthz",
        memoryReservationMb: 512,
        memoryLimitMb: 1536,
        memoryCeilingMb: 1536,
        cpuLimit: 4,
        autoDeploy: false,
        previewDeploys: false,
      });
      expect(config(await read(id))).toEqual(config(body));
    });

    test("a rename leaves every unsent field as it was", async () => {
      const before = await read(id);
      const response = await patch(id, { name: "patch-renamed" });
      expect(response.status).toBe(200);
      const after = await read(id);
      expect(config(after)).toEqual({
        ...config(before),
        name: "patch-renamed",
      });
    });

    test("a null ceiling falls back to the derived one", async () => {
      const response = await patch(id, {
        memoryReservationMb: 300,
        memoryLimitMb: null,
      });
      expect(response.status).toBe(200);
      const after = await read(id);
      expect(after.memoryLimitMb).toBeNull();
      expect(after.memoryCeilingMb).toBe(300 * MEMORY_BURST_MULTIPLIER);
    });

    test("a ceiling below the reservation is a 400 and changes nothing", async () => {
      const before = await read(id);
      const response = await patch(id, { memoryLimitMb: 128 });
      expect(response.status).toBe(400);
      expect(config(await read(id))).toEqual(config(before));
    });

    test("a version of the other runtime is a 400 and changes nothing", async () => {
      const before = await read(id);
      const response = await patch(id, {
        runtime: "bun",
        runtimeVersion: "24",
      });
      expect(response.status).toBe(400);
      expect(config(await read(id))).toEqual(config(before));
    });

    test("renaming onto another target's name in the project is refused", async () => {
      await create({
        projectId: projectId("tgt-patch"),
        name: "patch-sibling",
        repoOwner: "denizlg24",
        repoName: "sibling",
        hostname: "patch-sibling",
      });
      const before = await read(id);
      const response = await patch(id, { name: "patch-sibling" });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect((await read(id)).name).toBe(before.name);
    });

    test("an unknown target is a 404", async () => {
      const response = await patch(crypto.randomUUID(), { healthPath: "/x" });
      expect(response.status).toBe(404);
    });
  });

  describe("DELETE /targets/:id", () => {
    test("removes the target and its domains and answers its id", async () => {
      const target = await create({
        projectId: projectId("tgt-del"),
        name: "del-app",
        repoOwner: "denizlg24",
        repoName: "del",
      });
      expect(await domains(target.id)).toHaveLength(1);
      const response = await request(`/targets/${target.id}`, "DELETE");
      expect(response.status).toBe(200);
      expect(deletedSchema.parse(await response.json()).data.id).toBe(
        target.id,
      );
      expect((await request(`/targets/${target.id}`)).status).toBe(404);
      const left = await db
        .select({ id: deployDomains.id })
        .from(deployDomains)
        .where(eq(deployDomains.targetId, target.id));
      expect(left).toHaveLength(0);
    });

    test("an unknown target is a 404", async () => {
      const response = await request(
        `/targets/${crypto.randomUUID()}`,
        "DELETE",
      );
      expect(response.status).toBe(404);
    });
  });

  describe("updateDeployTarget", () => {
    let id = "";

    beforeAll(async () => {
      id = (
        await create({
          projectId: projectId("tgt-patch"),
          name: "direct-app",
          repoOwner: "denizlg24",
          repoName: "direct",
          hostname: "direct-app",
        })
      ).id;
    });

    test("returns and persists the patched row", async () => {
      const updated = await updateDeployTarget(db, await row(id), {
        healthPath: "/live",
        memoryReservationMb: 128,
        runtime: "bun",
        runtimeVersion: "1.3.14",
      });
      expect(updated.healthPath).toBe("/live");
      expect(updated.memoryReservationMb).toBe(128);
      expect(updated.runtime).toBe("bun");
      expect(updated.runtimeVersion).toBe("1.3.14");
      const stored = await row(id);
      expect(stored.healthPath).toBe("/live");
      expect(stored.memoryReservationMb).toBe(128);
    });

    test("an empty patch changes nothing", async () => {
      const before = await row(id);
      const after = await updateDeployTarget(db, before, {});
      expect(after.healthPath).toBe(before.healthPath);
      expect(after.memoryReservationMb).toBe(before.memoryReservationMb);
      expect(after.name).toBe(before.name);
    });

    test("refuses a ceiling below the reservation and leaves the row", async () => {
      const before = await row(id);
      await expect(
        updateDeployTarget(db, before, {
          memoryReservationMb: 1024,
          memoryLimitMb: 256,
        }),
      ).rejects.toThrow();
      expect((await row(id)).memoryReservationMb).toBe(
        before.memoryReservationMb,
      );
    });

    test("refuses a version of the other runtime and leaves the row", async () => {
      const before = await row(id);
      await expect(
        updateDeployTarget(db, before, { runtimeVersion: "22" }),
      ).rejects.toThrow();
      expect((await row(id)).runtimeVersion).toBe(before.runtimeVersion);
    });

    test("refuses a rename onto a sibling's name and leaves the row", async () => {
      const before = await row(id);
      await expect(
        updateDeployTarget(db, before, { name: "patch-sibling" }),
      ).rejects.toThrow();
      expect((await row(id)).name).toBe("direct-app");
    });
  });

  describe("PATCH /domains/:id", () => {
    test("making the generated domain primary while an active manual domain exists is 400 DOMAIN_GENERATED_PRIMARY", async () => {
      const target = await create({
        projectId: projectId("tgt-refuse"),
        name: "refuse-app",
        repoOwner: "denizlg24",
        repoName: "refuse",
      });
      const generated = (await domains(target.id)).find(
        (domain) => domain.origin === "generated",
      );
      if (generated === undefined) throw new Error("no generated domain");
      const manual = "shop-refuse.example.org";
      await db
        .update(deployDomains)
        .set({ isPrimary: false, status: "active" })
        .where(eq(deployDomains.targetId, target.id));
      await db.insert(deployDomains).values({
        targetId: target.id,
        hostname: manual,
        mode: "custom_hostname",
        origin: "manual",
        isPrimary: true,
        status: "active",
        sslValidationMethod: "http",
      });

      const response = await request(`/domains/${generated.id}`, "PATCH", {
        isPrimary: true,
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("400 ");
      expect(apiErrorResponseSchema.parse(JSON.parse(text)).error.code).toBe(
        "DOMAIN_GENERATED_PRIMARY",
      );
      expect(
        (await domains(target.id))
          .filter((domain) => domain.isPrimary)
          .map((domain) => domain.hostname),
      ).toEqual([manual]);
    });
  });
});
