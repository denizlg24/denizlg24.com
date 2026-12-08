import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  createDb,
  createProvisionerRegistry,
  type PeekableRateLimitStore,
  type Provisioner,
  type RateLimitDecision,
  type SearchKeyClient,
} from "@repo/cloud-core";
import {
  deployments,
  deployTargets,
  notificationEvents,
  projects,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core/db/schema";
import type {
  DbType,
  DeploymentKind,
  DeploymentStatus,
  DeploymentStatusUpdate,
  NotificationPayload,
  NotificationType,
} from "@repo/schemas/cloud";
import { eq, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import {
  databaseClaimStore,
  NotificationDispatcher,
  type Notifier,
} from "../ops/notifications";
import { ForgeOps } from "./ops";
import { DeployAgentProxy } from "./proxy";
import { deployRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the project, deploy, registry and notification tables are truncated.
 *
 * Drives the agent's status route and reads what the notification dispatcher
 * recorded. The deploy agent is a fetch stub behind the real proxy; the only
 * notifier is a recording webhook fake. Cloudflare and GitHub are absent.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const AGENT_TOKEN = "c".repeat(48);
const CONSOLE_URL = "https://cloud.denizlg24.test";

const GROUP = "notify-grp";
const SITE = "notify-web";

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

function recordingWebhook(): Notifier & { calls: NotificationPayload[] } {
  const calls: NotificationPayload[] = [];
  return {
    calls,
    channel: "webhook",
    enabled: true,
    target: "hooks.example.net",
    async send(input) {
      calls.push(input);
      return true;
    },
  };
}

const SITE_PROPERTIES = {
  projectSlug: "notify",
  repository: { owner: "denizlg24", name: "notify", productionBranch: "main" },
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

describeDb("deploy notifications from the agent status route", () => {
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
    zoneName: "denizlg24.com",
    github: null,
  });
  const webhook = recordingWebhook();
  const notifications = new NotificationDispatcher({
    claims: databaseClaimStore(db),
    notifiers: [webhook],
  });

  const deploy = deployRoutes({
    db,
    forge: forgeOps,
    github: null,
    githubAppSlug: null,
    envoyEnv: null,
    agentToken: AGENT_TOKEN,
    envEncryptionKey: "notify-test-env-encryption-key-32-bytes!!",
    kms: null,
    databaseEncryptionSecret: "notify-test-database-encryption-secret",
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
    s3CredentialEncryptionKey: "notify-test-s3-credential-key-32-bytes!!",
    storage: {
      async ensureProjectRoot() {
        throw new Error("not used by the status route");
      },
    },
    provisioners: createProvisionerRegistry([
      new IdleProvisioner("postgres"),
      new IdleProvisioner("mongodb"),
      new IdleProvisioner("redis"),
    ]),
    meili: idleSearch,
    notifications,
    consoleUrl: CONSOLE_URL,
  });

  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    deploy,
  });

  const PROJECT = crypto.randomUUID();
  const SITE_TARGET = crypto.randomUUID();
  const BARE_TARGET = crypto.randomUUID();

  async function seedDeployment(
    targetId: string,
    kind: DeploymentKind,
    status: DeploymentStatus,
  ): Promise<string> {
    const id = crypto.randomUUID();
    await db.insert(deployments).values({
      id,
      targetId,
      kind,
      status,
      gitRef: kind === "preview" ? "refs/pull/7/head" : "refs/heads/main",
      gitSha: id.replaceAll("-", "").padEnd(40, "0"),
      gitMessage: "a change",
      hostname: `${id.slice(0, 8)}.forge.example.com`,
      memoryReservationMb: 256,
      memoryCeilingMb: 512,
      triggeredBy: "git",
      prNumber: kind === "preview" ? 7 : null,
      startedAt: new Date(),
    });
    return id;
  }

  async function report(
    id: string,
    update: DeploymentStatusUpdate,
  ): Promise<Response> {
    return await app.request(
      `${API}/api/deploy/agent/deployments/${id}/status`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${AGENT_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(update),
      },
    );
  }

  const failed: DeploymentStatusUpdate = {
    status: "failed",
    error: "build exploded at step 4",
  };
  const ready: DeploymentStatusUpdate = {
    status: "ready",
    port: 3000,
    containerId: "c0ffee1234",
  };

  async function eventsOf(type: NotificationType) {
    return await db
      .select()
      .from(notificationEvents)
      .where(eq(notificationEvents.type, type));
  }

  async function waitForEvents(type: NotificationType) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const rows = await eventsOf(type);
      if (rows.length > 0) return rows;
      await Bun.sleep(50);
    }
    return await eventsOf(type);
  }

  /** Lets any fire-and-forget dispatch land before asserting absence. */
  async function settle(): Promise<void> {
    await Bun.sleep(500);
  }

  function consoleUrlFor(deploymentId: string): string {
    return `${CONSOLE_URL}/g/${GROUP}/Deniz.Web/sites/${SITE}/deployments/${deploymentId}`;
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${notificationEvents}, ${deployments}, ${deployTargets}, ${projects}, ${rmResources}, ${rmResourceGroups}, ${users} CASCADE`,
    );
    const ownerId = crypto.randomUUID();
    const now = new Date();
    await db.insert(users).values({
      id: ownerId,
      createdAt: now,
      email: "notify-owner@example.com",
      passwordHash: "unused",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      updatedAt: now,
      username: "notify-owner",
    });
    await db.insert(projects).values({
      id: PROJECT,
      name: "Notify",
      slug: "notify",
      ownerId,
    });
    for (const target of [
      { id: SITE_TARGET, name: "notify-web" },
      { id: BARE_TARGET, name: "notify-bare" },
    ]) {
      await db.insert(deployTargets).values({
        id: target.id,
        projectId: PROJECT,
        name: target.name,
        repoOwner: "denizlg24",
        repoName: "notify",
      });
    }
    const groupId = crypto.randomUUID();
    await db.insert(rmResourceGroups).values({
      id: groupId,
      name: GROUP,
      createdBy: "portal",
      lastModifiedBy: "portal",
    });
    await db.insert(rmResources).values({
      id: crypto.randomUUID(),
      groupId,
      type: "Deniz.Web/sites",
      name: SITE,
      properties: SITE_PROPERTIES,
      tags: {},
      provisioningState: "Succeeded",
      backingType: "deploy_target",
      backingId: SITE_TARGET,
      createdAt: now,
      createdBy: "portal",
      lastModifiedAt: now,
      lastModifiedBy: "portal",
    });
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE TABLE ${notificationEvents}`);
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  test("a failed production deployment of a platform site records deployment_failed", async () => {
    const id = await seedDeployment(SITE_TARGET, "production", "building");
    const response = await report(id, failed);
    expect(response.ok).toBe(true);

    const rows = await waitForEvents("deployment_failed");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.lastPayload?.type).toBe("deployment_failed");
  });

  test("the deployment_failed payload links to the deployment in the console", async () => {
    const id = await seedDeployment(SITE_TARGET, "production", "building");
    expect((await report(id, failed)).ok).toBe(true);

    const [row] = await waitForEvents("deployment_failed");
    expect(row?.lastPayload?.url).toBe(consoleUrlFor(id));
  });

  test("a failed preview of a platform site also records deployment_failed", async () => {
    const id = await seedDeployment(SITE_TARGET, "preview", "building");
    expect((await report(id, failed)).ok).toBe(true);

    const [row] = await waitForEvents("deployment_failed");
    expect(row?.lastPayload?.url).toBe(consoleUrlFor(id));
  });

  test("a failed deployment records no production_deployed", async () => {
    const id = await seedDeployment(SITE_TARGET, "production", "building");
    expect((await report(id, failed)).ok).toBe(true);
    await waitForEvents("deployment_failed");
    await settle();
    expect(await eventsOf("production_deployed")).toEqual([]);
  });

  test("a production deployment reaching ready records production_deployed", async () => {
    const id = await seedDeployment(SITE_TARGET, "production", "deploying");
    const response = await report(id, ready);
    expect(response.ok).toBe(true);

    const rows = await waitForEvents("production_deployed");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.lastPayload?.type).toBe("production_deployed");
    expect(rows[0]?.lastPayload?.url).toBe(consoleUrlFor(id));
    await settle();
    expect(await eventsOf("deployment_failed")).toEqual([]);
  });

  test("a preview reaching ready records neither deployment_failed nor production_deployed", async () => {
    const id = await seedDeployment(SITE_TARGET, "preview", "deploying");
    expect((await report(id, ready)).ok).toBe(true);
    await settle();
    expect(await eventsOf("production_deployed")).toEqual([]);
    expect(await eventsOf("deployment_failed")).toEqual([]);
  });

  test("a failed deployment of a target with no platform site still records forge_deploy_failed", async () => {
    const id = await seedDeployment(BARE_TARGET, "production", "building");
    expect((await report(id, failed)).ok).toBe(true);

    const rows = await waitForEvents("forge_deploy_failed");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.lastPayload?.type).toBe("forge_deploy_failed");
  });

  test("a target with no platform site records no deployment_failed", async () => {
    const id = await seedDeployment(BARE_TARGET, "production", "building");
    expect((await report(id, failed)).ok).toBe(true);
    await waitForEvents("forge_deploy_failed");
    await settle();
    expect(await eventsOf("deployment_failed")).toEqual([]);
  });

  test("a ready production deployment of a target with no platform site records no production_deployed", async () => {
    const id = await seedDeployment(BARE_TARGET, "production", "deploying");
    expect((await report(id, ready)).ok).toBe(true);
    await settle();
    expect(await eventsOf("production_deployed")).toEqual([]);
  });

  test("the recorded deploy notifications are delivered", async () => {
    const before = webhook.calls.length;
    const id = await seedDeployment(SITE_TARGET, "production", "deploying");
    expect((await report(id, ready)).ok).toBe(true);
    await waitForEvents("production_deployed");
    await settle();
    const sent = webhook.calls
      .slice(before)
      .filter((call) => call.type === "production_deployed");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(consoleUrlFor(id));
  });
});
