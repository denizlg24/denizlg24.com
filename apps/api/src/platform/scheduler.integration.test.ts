import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes } from "node:crypto";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core";
import {
  deployDomains,
  deployments,
  deployTargets,
  kvSecrets,
  kvSecretVersions,
  kvVaults,
  projects,
  rmActivity,
  rmOperations,
  rmSchedulerJobStates,
} from "@repo/cloud-core/db/schema";
import {
  createProviderRegistry,
  createRootKeyRing,
  createSchedulerProvider,
  type ExecBinding,
  type ExecRunInput,
  type ExecRunResult,
  type PicronClient,
  type PicronJob,
  type PicronJobInput,
  type PicronRun,
  resolveJobRun,
  type Scheduler,
  SchedulerTargetUnavailableError,
  SingleUseTicketStore,
} from "@repo/cloud-core/platform";
import { oauthClientCredentialsSchema } from "@repo/schemas/cloud";
import {
  formatResourceId,
  type ParsedResourceId,
  picronRunSchema,
  platformErrorResponseSchema,
  resourceSchema,
  runJobResponseSchema,
  schedulerExecResponseSchema,
  schedulerLastRunSchema,
  schedulerResolveResponseSchema,
  schedulerRunListSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, vault and deploy tables are truncated.
 *
 * Boundaries faked: picron (an in-memory PicronClient), the deploy agent's
 * exec channel (an ExecRunner that records its input), and secret reads at
 * resolve time (an injected SecretReader). Vaults and secrets themselves are
 * real, written through the vault routes, so references are real rows.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const ISSUER = `${API}/api/auth`;
const AUTH_APP = "https://auth.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const ROOT_1 = randomBytes(32);

const OWNER_ID = "5c4ed000-0000-4000-8000-0000000000ff";
const PROJECT_ID = "5c4ed000-0000-4000-8000-000000000001";
const SITE_PORT = 41_234;
const SITE_CONTAINER = "abcdef0123456789abcdef0123456789";
const PRIMARY_HOST = "acme.example.com";

const SECRET_VALUES: Record<string, string> = {
  "acme-kv/cron-token": "Bearer resolved-cron-token",
  "acme-kv/second-token": "resolved-second-token",
};

const tokenSchema = z.object({ access_token: z.string() });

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

function jobParsed(group: string, name: string): ParsedResourceId {
  return { group, type: "Deniz.Scheduler/jobs", names: [name] };
}

function jobPath(group: string, name: string): string {
  return formatResourceId(jobParsed(group, name));
}

function encodedJob(group: string, name: string): string {
  return encodeURIComponent(jobPath(group, name));
}

function expectedResolverUrl(group: string, name: string): string {
  return `${API}/platform/v1/internal/scheduler/jobs/${encodedJob(group, name)}/resolve`;
}

const readOnlySchema = z.object({
  lastRun: schedulerLastRunSchema.nullable(),
  nextRuns: z.array(z.string()),
});

function readOnlyOf(job: { properties: unknown }) {
  return readOnlySchema.parse(job.properties);
}

class FakePicron implements PicronClient {
  readonly jobs = new Map<string, PicronJob>();
  readonly upserts: { externalId: string; input: PicronJobInput }[] = [];
  readonly deletes: string[] = [];
  readonly triggers: string[] = [];
  skipNextTrigger = false;
  histories = new Map<string, PicronRun[]>();

  async upsertJob(
    externalId: string,
    input: PicronJobInput,
  ): Promise<PicronJob> {
    this.upserts.push({ externalId, input });
    const job: PicronJob = { ...input, external_id: externalId };
    this.jobs.set(externalId, job);
    return job;
  }

  async getJob(externalId: string): Promise<PicronJob | null> {
    return this.jobs.get(externalId) ?? null;
  }

  async deleteJob(externalId: string): Promise<void> {
    this.deletes.push(externalId);
    this.jobs.delete(externalId);
  }

  async trigger(externalId: string): Promise<{ started: boolean }> {
    this.triggers.push(externalId);
    if (this.skipNextTrigger) {
      this.skipNextTrigger = false;
      return { started: false };
    }
    return { started: true };
  }

  async history(externalId: string, limit: number): Promise<PicronRun[]> {
    return (this.histories.get(externalId) ?? []).slice(0, limit);
  }

  async listExternalJobs(): Promise<PicronJob[]> {
    return [...this.jobs.values()];
  }

  reset(): void {
    this.jobs.clear();
    this.upserts.length = 0;
    this.deletes.length = 0;
    this.triggers.length = 0;
    this.skipNextTrigger = false;
    this.histories.clear();
  }
}

class FakeRunner {
  readonly inputs: ExecRunInput[] = [];
  next: ExecRunResult = { exitCode: 0, output: "ok\n", timedOut: false };

  async run(input: ExecRunInput): Promise<ExecRunResult> {
    this.inputs.push(input);
    return this.next;
  }
}

function urlJobBody(overrides: Record<string, unknown> = {}) {
  return {
    properties: {
      schedule: { expression: "*/5 * * * *", timeZone: "UTC" },
      target: {
        kind: "url",
        url: "https://example.com/cron?x=1",
        method: "POST",
        headers: {
          Authorization: {
            kind: "vault",
            vault: "acme-kv",
            secret: "cron-token",
          },
          "Content-Type": { kind: "plain", value: "application/json" },
        },
        body: '{"ping":true}',
      },
      timeoutMs: 45_000,
      retry: { attempts: 2, backoffMs: 5_000 },
      concurrency: "allow",
      ...overrides,
    },
  };
}

function siteJobBody(overrides: Record<string, unknown> = {}) {
  return {
    properties: {
      schedule: { expression: "0 3 * * *" },
      target: {
        kind: "site",
        site: "@resource(acme-web)",
        path: "/api/cron/sweep",
        ...overrides,
      },
    },
  };
}

function execJobBody(command: string[], shell = false) {
  return {
    properties: {
      schedule: { expression: "0 4 * * *" },
      target: {
        kind: "exec",
        site: "@resource(acme-web)",
        command,
        shell,
      },
      timeoutMs: 20_000,
    },
  };
}

describeDb("platform scheduler", () => {
  const db = createDb(DATABASE_URL ?? "postgresql://unset/unset_test", {
    max: 1,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [AUTH_APP],
    oauth: {
      authAppUrl: AUTH_APP,
      resources: {
        api: API,
        web: "https://denizlg24.com",
        mcp: "https://mcp.denizlg24.com/mcp",
        status: "https://status.denizlg24.com",
        macros: "https://macros.denizlg24.com",
        speech: "https://speech.denizlg24.com",
      },
    },
  });
  const kms = createRootKeyRing(new Map([["root-1", ROOT_1]]));
  const picron = new FakePicron();
  const runner = new FakeRunner();
  const tickets = new SingleUseTicketStore<ExecBinding>();
  const secretReads: string[] = [];
  async function readSecret(vault: string, secret: string): Promise<string> {
    secretReads.push(`${vault}/${secret}`);
    const value = SECRET_VALUES[`${vault}/${secret}`];
    if (value === undefined) throw new Error(`no secret ${vault}/${secret}`);
    return value;
  }
  const resolveDeps = {
    db,
    readSecret,
    tickets,
    publicBaseUrl: API,
  };

  const pending: (() => Promise<void>)[] = [];
  const schedule: Scheduler = (task) => {
    pending.push(task);
  };
  async function drain(): Promise<void> {
    while (pending.length > 0) {
      const task = pending.shift();
      if (task !== undefined) await task();
    }
  }

  function appWith(serviceClientId: string | null) {
    return createCloudApiApp({
      auth,
      db,
      oauth: { issuer: ISSUER, audience: API },
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [AUTH_APP],
      resourceManager: resourceManagerRoutes({
        db,
        kms,
        schedule,
        providers: createProviderRegistry([
          createSchedulerProvider({ picron, resolverBaseUrl: API }),
        ]),
        scheduler: {
          serviceClientId,
          resolve: resolveDeps,
          exec: { db, tickets, runner },
          picron,
        },
      }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "scheduler-routes-preview-share-secret-32b",
      }),
    });
  }

  const bootstrap = appWith(null);
  let app = bootstrap;
  let superCookie = "";
  let schedulerToken = "";
  let otherToken = "";
  let schedulerClientId = "";
  const groupIds = new Map<string, string>();

  async function seedSuperuser(username: string): Promise<string> {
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
    return cookieHeader(signIn.headers);
  }

  async function mintServiceToken(
    name: string,
  ): Promise<{ clientId: string; token: string }> {
    const created = await bootstrap.request(`${API}/api/oauth/clients`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superCookie },
      body: JSON.stringify({ kind: "service", name, resources: [API] }),
    });
    expect(created.status).toBe(201);
    const client = oauthClientCredentialsSchema.parse(
      z.object({ data: z.unknown() }).parse(await created.json()).data,
    );
    if (client.clientSecret === null) throw new Error("expected a secret");
    const basic = Buffer.from(
      `${client.clientId}:${client.clientSecret}`,
    ).toString("base64");
    const token = await bootstrap.request(`${API}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        resource: API,
        scope: "superuser",
      }),
    });
    expect(token.status).toBe(200);
    return {
      clientId: client.clientId,
      token: tokenSchema.parse(await token.json()).access_token,
    };
  }

  interface Call {
    method?: string;
    body?: unknown;
    cookie?: string | null;
    bearer?: string;
    ifMatch?: string;
  }

  async function call(
    path: string,
    { method = "GET", body, cookie = superCookie, bearer, ifMatch }: Call = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (ifMatch !== undefined) headers["if-match"] = ifMatch;
    if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
    else if (cookie !== null) headers.cookie = cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    return await app.request(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function errorCode(response: Response): Promise<string> {
    return platformErrorResponseSchema.parse(await response.json()).error.code;
  }

  async function putJob(
    group: string,
    name: string,
    body: unknown,
  ): Promise<Response> {
    const response = await call(jobPath(group, name), { method: "PUT", body });
    await drain();
    return response;
  }

  async function createJob(group: string, name: string, body: unknown) {
    const response = await putJob(group, name, body);
    if (response.status >= 300) {
      throw new Error(
        `create ${group}/${name} answered ${response.status}: ${await response.text()}`,
      );
    }
  }

  async function getJob(group: string, name: string) {
    const response = await call(jobPath(group, name));
    expect(response.status).toBe(200);
    return resourceSchema.parse(await response.json());
  }

  async function patchJob(
    group: string,
    name: string,
    body: unknown,
  ): Promise<Response> {
    const current = await call(jobPath(group, name));
    const etag = current.headers.get("etag");
    if (etag === null) throw new Error(`no etag on ${group}/${name}`);
    const response = await call(jobPath(group, name), {
      method: "PATCH",
      body,
      ifMatch: etag,
    });
    await drain();
    return response;
  }

  async function deleteJob(group: string, name: string): Promise<Response> {
    const response = await call(`${jobPath(group, name)}?confirm=${name}`, {
      method: "DELETE",
    });
    await drain();
    return response;
  }

  async function group(name: string): Promise<string> {
    const existing = groupIds.get(name);
    if (existing !== undefined) return existing;
    const [row] = await db
      .insert(rmResourceGroups)
      .values({ name, createdBy: "portal", lastModifiedBy: "portal" })
      .returning({ id: rmResourceGroups.id });
    if (!row) throw new Error("group insert returned nothing");
    groupIds.set(name, row.id);
    return row.id;
  }

  /** A site backed by a deploy target; returns the target id. */
  async function site(groupName: string, name: string): Promise<string> {
    const targetId = crypto.randomUUID();
    await db.insert(deployTargets).values({
      id: targetId,
      projectId: PROJECT_ID,
      name: `${groupName}-${name}`,
      repoOwner: "denizlg24",
      repoName: name,
    });
    await db.insert(rmResources).values({
      groupId: await group(groupName),
      type: "Deniz.Web/sites",
      name,
      properties: {
        projectSlug: "acme",
        repository: { owner: "denizlg24", name, productionBranch: "main" },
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
        previewDeploys: false,
        pausedAt: null,
      },
      tags: {},
      provisioningState: "Succeeded",
      backingType: "deploy_target",
      backingId: targetId,
      createdBy: "portal",
      lastModifiedBy: "portal",
    });
    return targetId;
  }

  async function liveDeployment(targetId: string): Promise<string> {
    const id = crypto.randomUUID();
    await db.insert(deployments).values({
      id,
      targetId,
      kind: "production",
      status: "ready",
      gitRef: "main",
      gitSha: "a".repeat(40),
      hostname: `${id}.forge.example.com`,
      containerId: SITE_CONTAINER,
      port: SITE_PORT,
      memoryReservationMb: 256,
      memoryCeilingMb: 512,
      triggeredBy: "git",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      readyAt: new Date("2026-12-01T00:05:00.000Z"),
    });
    return id;
  }

  async function resolve(
    groupName: string,
    name: string,
    bearer: string = schedulerToken,
  ): Promise<Response> {
    return await app.request(
      `${BASE}/internal/scheduler/jobs/${encodedJob(groupName, name)}/resolve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ trigger: "schedule", attempt: 1 }),
      },
    );
  }

  async function resolved(groupName: string, name: string) {
    const response = await resolve(groupName, name);
    if (response.status !== 200) {
      throw new Error(
        `resolve answered ${response.status}: ${await response.text()}`,
      );
    }
    return schedulerResolveResponseSchema.parse(await response.json());
  }

  async function execWith(url: string, authorization: string | null) {
    return await app.request(url, {
      method: "POST",
      headers: authorization === null ? {} : { authorization },
    });
  }

  let acmeTarget = "";

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${rmSchedulerJobStates}, ${deployDomains}, ${deployments}, ${deployTargets}, ${projects}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = await seedSuperuser("scheduler-owner");
    await db.insert(users).values({
      id: OWNER_ID,
      email: "project-owner@example.com",
      passwordHash: "not-a-real-hash",
      role: "superuser",
      status: "active",
      totpEnabled: true,
      username: "project-owner",
    });
    await db.insert(projects).values({
      id: PROJECT_ID,
      name: "Acme",
      slug: "acme",
      ownerId: OWNER_ID,
    });

    const scheduler = await mintServiceToken("scheduler");
    schedulerClientId = scheduler.clientId;
    schedulerToken = scheduler.token;
    otherToken = (await mintServiceToken("not-the-scheduler")).token;
    app = appWith(schedulerClientId);

    await group("acme");
    await group("other");
    acmeTarget = await site("acme", "acme-web");
    await site("other", "other-web");
    await db.insert(deployDomains).values({
      targetId: acmeTarget,
      hostname: PRIMARY_HOST,
      mode: "zone_record",
      isPrimary: true,
      status: "active",
    });

    for (const [vaultGroup, vault, secrets] of [
      ["acme", "acme-kv", ["cron-token", "second-token"]],
      ["other", "other-kv", ["foreign-token"]],
    ] as const) {
      const vaultPath = `/resourceGroups/${vaultGroup}/providers/Deniz.KeyVault/vaults/${vault}`;
      const created = await call(vaultPath, { method: "PUT", body: {} });
      if (created.status >= 300)
        throw new Error(
          `vault ${vault}: ${created.status} ${await created.text()}`,
        );
      for (const secret of secrets) {
        const written = await call(`${vaultPath}/secrets/${secret}`, {
          method: "PUT",
          body: { value: `stored-${secret}` },
        });
        if (written.status >= 300)
          throw new Error(
            `secret ${secret}: ${written.status} ${await written.text()}`,
          );
      }
    }
  });

  beforeEach(() => {
    picron.reset();
    runner.inputs.length = 0;
    runner.next = { exitCode: 0, output: "ok\n", timedOut: false };
    secretReads.length = 0;
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("provider: validation", () => {
    test("refuses a target.site in another group with CROSS_GROUP_REFERENCE", async () => {
      const response = await putJob(
        "acme",
        "cross-site",
        siteJobBody({
          site: "@resource(/resourceGroups/other/providers/Deniz.Web/sites/other-web)",
        }),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(await errorCode(response)).toBe("CROSS_GROUP_REFERENCE");
    });

    test("refuses a target.site missing from the group with TARGET_SITE_NOT_FOUND", async () => {
      const response = await putJob(
        "acme",
        "missing-site",
        siteJobBody({ site: "@resource(no-such-site)" }),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(await errorCode(response)).toBe("TARGET_SITE_NOT_FOUND");
    });

    test("a site that exists only in another group is not found in this one", async () => {
      const response = await putJob(
        "acme",
        "wrong-group-site",
        siteJobBody({ site: "@resource(other-web)" }),
      );
      expect(await errorCode(response)).toBe("TARGET_SITE_NOT_FOUND");
    });

    test("refuses a @resource header value with SETTING_UNRESOLVABLE", async () => {
      const response = await putJob(
        "acme",
        "resource-header",
        urlJobBody({
          target: {
            kind: "url",
            url: "https://example.com/cron",
            headers: {
              "X-Db": {
                kind: "resource",
                resource: "acme-db",
                property: "host",
              },
            },
          },
        }),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(await errorCode(response)).toBe("SETTING_UNRESOLVABLE");
    });

    test("refuses a template header value with SETTING_UNRESOLVABLE", async () => {
      const response = await putJob(
        "acme",
        "template-header",
        urlJobBody({
          target: {
            kind: "url",
            url: "https://example.com/cron",
            headers: {
              "X-Db": {
                kind: "template",
                template: "pg://${@resource(acme-db).host}",
              },
            },
          },
        }),
      );
      expect(await errorCode(response)).toBe("SETTING_UNRESOLVABLE");
    });

    test("refuses a @vault header naming another group's vault with CROSS_GROUP_REFERENCE", async () => {
      const response = await putJob(
        "acme",
        "foreign-vault",
        urlJobBody({
          target: {
            kind: "url",
            url: "https://example.com/cron",
            headers: {
              Authorization: {
                kind: "vault",
                vault: "other-kv",
                secret: "foreign-token",
              },
            },
          },
        }),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(await errorCode(response)).toBe("CROSS_GROUP_REFERENCE");
    });

    test("a refused job reaches picron neither as an upsert nor otherwise", async () => {
      await putJob(
        "acme",
        "refused-job",
        siteJobBody({ site: "@resource(nope-site)" }),
      );
      expect(picron.upserts).toEqual([]);
    });

    test("lastRun written on a PUT is ignored, not an error", async () => {
      const response = await putJob(
        "acme",
        "writes-last-run",
        urlJobBody({
          lastRun: {
            at: "2026-12-01T00:00:00.000Z",
            status: "success",
            durationMs: 10,
          },
        }),
      );
      expect(response.status).toBeLessThan(300);
      const job = await getJob("acme", "writes-last-run");
      expect(readOnlyOf(job).lastRun).toBeNull();
    });

    test("nextRuns written on a PUT is ignored and recomputed", async () => {
      const response = await putJob(
        "acme",
        "writes-next-runs",
        urlJobBody({ nextRuns: ["2030-01-01T00:00:00.000Z"] }),
      );
      expect(response.status).toBeLessThan(300);
      const job = await getJob("acme", "writes-next-runs");
      const nextRuns = z.array(z.string()).parse(readOnlyOf(job).nextRuns);
      expect(nextRuns).not.toContain("2030-01-01T00:00:00.000Z");
      expect(nextRuns.length).toBe(5);
    });

    test("lastRun and nextRuns written on a PATCH are ignored", async () => {
      await createJob("acme", "patch-read-only", urlJobBody());
      const response = await patchJob("acme", "patch-read-only", {
        properties: {
          lastRun: {
            at: "2026-12-01T00:00:00.000Z",
            status: "failed",
            durationMs: 1,
          },
          nextRuns: ["2030-01-01T00:00:00.000Z"],
        },
      });
      expect(response.status).toBeLessThan(300);
      const job = await getJob("acme", "patch-read-only");
      expect(readOnlyOf(job).lastRun).toBeNull();
      expect(z.array(z.string()).parse(readOnlyOf(job).nextRuns)).not.toContain(
        "2030-01-01T00:00:00.000Z",
      );
    });

    test("refuses an invalid cron expression", async () => {
      const response = await putJob(
        "acme",
        "bad-cron",
        urlJobBody({ schedule: { expression: "0 9 * *" } }),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });

    test("Deniz.Scheduler/schedulers is read-only", async () => {
      const response = await call(
        "/resourceGroups/platform/providers/Deniz.Scheduler/schedulers/picron",
        {
          method: "PUT",
          body: { properties: { baseUrl: "https://picron.example.com" } },
        },
      );
      await drain();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });

  describe("provider: apply and delete", () => {
    test("apply upserts into picron keyed by the resource id", async () => {
      await createJob("acme", "apply-url", urlJobBody());
      const keys = picron.upserts.map((upsert) => upsert.externalId);
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) expect(key).toBe(jobPath("acme", "apply-url"));
    });

    test("apply sends only the resolver job fields", async () => {
      await createJob("acme", "apply-fields", urlJobBody());
      const upsert = picron.upserts.at(-1);
      expect(upsert).toBeDefined();
      if (!upsert) return;
      expect(Object.keys(upsert.input).sort()).toEqual(
        [
          "concurrency",
          "enabled",
          "expression",
          "name",
          "resolver_url",
          "retry",
          "timeout_ms",
          "timezone",
        ].sort(),
      );
      expect({ ...upsert.input, name: "-" }).toEqual({
        name: "-",
        expression: "*/5 * * * *",
        timezone: "UTC",
        enabled: true,
        timeout_ms: 45_000,
        concurrency: "allow",
        retry: { attempts: 2, backoff_ms: 5_000 },
        resolver_url: expectedResolverUrl("acme", "apply-fields"),
      });
    });

    test("apply sends no target, header or secret material", async () => {
      await createJob("acme", "apply-no-secrets", urlJobBody());
      const text = JSON.stringify(picron.upserts);
      expect(text).not.toContain("example.com/cron");
      expect(text).not.toContain("cron-token");
      expect(text).not.toContain("resolved-cron-token");
      expect(text).not.toContain("application/json");
      expect(text).not.toContain("ping");
    });

    test("a disabled job is pushed disabled", async () => {
      await createJob("acme", "apply-disabled", urlJobBody({ enabled: false }));
      expect(picron.upserts.at(-1)?.input.enabled).toBe(false);
    });

    test("an update pushes the new definition to the same key", async () => {
      await createJob("acme", "apply-update", urlJobBody());
      const patch = await patchJob("acme", "apply-update", {
        properties: { enabled: false },
      });
      expect(patch.status).toBeLessThan(300);
      const last = picron.upserts.at(-1);
      expect(last?.externalId).toBe(jobPath("acme", "apply-update"));
      expect(last?.input.enabled).toBe(false);
      expect(last?.input.expression).toBe("*/5 * * * *");
    });

    test("the job's read-back holds the defaults it was given", async () => {
      await createJob("acme", "read-defaults", siteJobBody());
      const job = await getJob("acme", "read-defaults");
      expect(job.provisioningState).toBe("Succeeded");
      expect(job.properties).toMatchObject({
        schedule: { expression: "0 3 * * *", timeZone: "Europe/Lisbon" },
        target: {
          kind: "site",
          site: "@resource(acme-web)",
          slot: "production",
          path: "/api/cron/sweep",
          method: "POST",
        },
        timeoutMs: 30_000,
        retry: { attempts: 0, backoffMs: 30_000 },
        concurrency: "skip",
        enabled: true,
        notify: { afterConsecutiveFailures: 3, onRecovery: false },
      });
    });

    test("nextRuns is computed at read time and lies in the future", async () => {
      await createJob(
        "acme",
        "read-next-runs",
        urlJobBody({ schedule: { expression: "* * * * *", timeZone: "UTC" } }),
      );
      const before = Date.now();
      const job = await getJob("acme", "read-next-runs");
      const nextRuns = z.array(z.string()).parse(readOnlyOf(job).nextRuns);
      expect(nextRuns.length).toBe(5);
      const times = nextRuns.map((value) => Date.parse(value));
      for (const time of times) expect(time).toBeGreaterThan(before - 1);
      for (let index = 1; index < times.length; index += 1) {
        expect((times[index] ?? 0) - (times[index - 1] ?? 0)).toBe(60_000);
      }
    });

    test("a disabled job reads back with no nextRuns", async () => {
      await createJob("acme", "read-disabled", urlJobBody({ enabled: false }));
      const job = await getJob("acme", "read-disabled");
      expect(readOnlyOf(job).nextRuns).toEqual([]);
    });

    test("lastRun is null before any run", async () => {
      await createJob("acme", "read-no-runs", urlJobBody());
      const job = await getJob("acme", "read-no-runs");
      expect(readOnlyOf(job).lastRun).toBeNull();
    });

    test("a delete without ?confirm is refused with 400 CONFIRMATION_REQUIRED", async () => {
      await createJob("acme", "delete-unconfirmed", urlJobBody());
      const response = await call(jobPath("acme", "delete-unconfirmed"), {
        method: "DELETE",
      });
      await drain();
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe("CONFIRMATION_REQUIRED");
      expect(picron.deletes).toEqual([]);
      expect((await call(jobPath("acme", "delete-unconfirmed"))).status).toBe(
        200,
      );
    });

    test("delete removes the job from picron", async () => {
      await createJob("acme", "delete-me", urlJobBody());
      const response = await deleteJob("acme", "delete-me");
      expect(response.status).toBeLessThan(300);
      expect(picron.deletes).toContain(jobPath("acme", "delete-me"));
      expect(picron.jobs.has(jobPath("acme", "delete-me"))).toBe(false);
    });

    test("delete is a hard delete: the resource is gone", async () => {
      await createJob("acme", "hard-delete", urlJobBody());
      await deleteJob("acme", "hard-delete");
      const response = await call(jobPath("acme", "hard-delete"));
      expect(response.status).toBe(404);
      const rows = await db
        .select({ id: rmResources.id })
        .from(rmResources)
        .where(eq(rmResources.name, "hard-delete"));
      expect(rows).toEqual([]);
    });

    test("a hard-deleted name can be created again", async () => {
      await createJob("acme", "recreate-me", urlJobBody());
      await deleteJob("acme", "recreate-me");
      const again = await putJob("acme", "recreate-me", urlJobBody());
      expect(again.status).toBeLessThan(300);
    });
  });

  describe("references", () => {
    async function edgesOf(name: string) {
      const [row] = await db
        .select({ id: rmResources.id })
        .from(rmResources)
        .where(eq(rmResources.name, name));
      if (!row) throw new Error(`no row for ${name}`);
      const edges = await db
        .select({
          to: rmResources.name,
          type: rmResources.type,
        })
        .from(rmReferences)
        .innerJoin(rmResources, eq(rmReferences.toResourceId, rmResources.id))
        .where(eq(rmReferences.fromResourceId, row.id));
      return edges.map((edge) => `${edge.type}:${edge.to}`).sort();
    }

    test("a url job has one edge per referenced vault secret", async () => {
      await createJob(
        "acme",
        "refs-url",
        urlJobBody({
          target: {
            kind: "url",
            url: "https://example.com/cron",
            headers: {
              Authorization: {
                kind: "vault",
                vault: "acme-kv",
                secret: "cron-token",
              },
              "X-Second": {
                kind: "vault",
                vault: "acme-kv",
                secret: "second-token",
              },
              "X-Again": {
                kind: "vault",
                vault: "acme-kv",
                secret: "cron-token",
              },
              "X-Plain": { kind: "plain", value: "p" },
            },
          },
        }),
      );
      expect(await edgesOf("refs-url")).toEqual([
        "Deniz.KeyVault/vaults/secrets:cron-token",
        "Deniz.KeyVault/vaults/secrets:second-token",
      ]);
    });

    test("a site job has an edge to its target site and each secret", async () => {
      await createJob(
        "acme",
        "refs-site",
        siteJobBody({
          headers: {
            Authorization: {
              kind: "vault",
              vault: "acme-kv",
              secret: "cron-token",
            },
          },
        }),
      );
      expect(await edgesOf("refs-site")).toEqual([
        "Deniz.KeyVault/vaults/secrets:cron-token",
        "Deniz.Web/sites:acme-web",
      ]);
    });

    test("an exec job has an edge to its target site", async () => {
      await createJob("acme", "refs-exec", execJobBody(["true"]));
      expect(await edgesOf("refs-exec")).toEqual(["Deniz.Web/sites:acme-web"]);
    });

    test("an update that drops a secret drops its edge", async () => {
      await createJob(
        "acme",
        "refs-update",
        urlJobBody({
          target: {
            kind: "url",
            url: "https://example.com/cron",
            headers: {
              Authorization: {
                kind: "vault",
                vault: "acme-kv",
                secret: "cron-token",
              },
            },
          },
        }),
      );
      await patchJob("acme", "refs-update", {
        properties: {
          target: { kind: "url", url: "https://example.com/cron", headers: {} },
        },
      });
      expect(await edgesOf("refs-update")).toEqual([]);
    });
  });

  describe("resolve route: access", () => {
    test("answers 403 to a bearer from another machine client", async () => {
      await createJob("acme", "access-job", urlJobBody());
      const response = await resolve("acme", "access-job", otherToken);
      expect(response.status).toBe(403);
    });

    test("refuses a superuser cookie session", async () => {
      await createJob("acme", "access-cookie", urlJobBody());
      const response = await app.request(
        `${BASE}/internal/scheduler/jobs/${encodedJob("acme", "access-cookie")}/resolve`,
        {
          method: "POST",
          headers: { cookie: superCookie, "content-type": "application/json" },
          body: JSON.stringify({ trigger: "schedule", attempt: 1 }),
        },
      );
      expect(response.status).toBeGreaterThanOrEqual(401);
      expect(response.status).toBeLessThanOrEqual(403);
    });

    test("refuses a request with no credential", async () => {
      await createJob("acme", "access-none", urlJobBody());
      const response = await app.request(
        `${BASE}/internal/scheduler/jobs/${encodedJob("acme", "access-none")}/resolve`,
        { method: "POST" },
      );
      expect(response.status).toBeGreaterThanOrEqual(401);
      expect(response.status).toBeLessThanOrEqual(403);
    });

    test("answers the scheduler's own client", async () => {
      await createJob("acme", "access-ok", urlJobBody());
      expect((await resolve("acme", "access-ok")).status).toBe(200);
    });

    test("with no scheduler client configured nothing resolves", async () => {
      await createJob("acme", "access-unconfigured", urlJobBody());
      const previous = app;
      app = bootstrap;
      try {
        const response = await resolve("acme", "access-unconfigured");
        expect(response.status).toBeGreaterThanOrEqual(400);
      } finally {
        app = previous;
      }
    });
  });

  describe("the scheduler's client elsewhere", () => {
    test("gets 403 listing resource groups", async () => {
      const response = await call("/resourceGroups", {
        bearer: schedulerToken,
      });
      expect(response.status).toBe(403);
    });

    test("gets 403 reading a job", async () => {
      await createJob("acme", "elsewhere-read", urlJobBody());
      const response = await call(jobPath("acme", "elsewhere-read"), {
        bearer: schedulerToken,
      });
      expect(response.status).toBe(403);
    });

    test("gets 403 writing a job", async () => {
      const response = await call(jobPath("acme", "elsewhere-write"), {
        method: "PUT",
        body: urlJobBody(),
        bearer: schedulerToken,
      });
      await drain();
      expect(response.status).toBe(403);
      expect(picron.upserts).toEqual([]);
    });

    test("gets 403 running a job", async () => {
      await createJob("acme", "elsewhere-run", urlJobBody());
      const response = await call(`${jobPath("acme", "elsewhere-run")}/run`, {
        method: "POST",
        bearer: schedulerToken,
      });
      expect(response.status).toBe(403);
      expect(picron.triggers).toEqual([]);
    });

    test("gets 403 revealing a secret", async () => {
      const response = await call(
        "/resourceGroups/acme/providers/Deniz.KeyVault/vaults/acme-kv/secrets/cron-token/reveal",
        { method: "POST", bearer: schedulerToken },
      );
      expect(response.status).toBe(403);
    });

    test("gets 403 on a cloud API route", async () => {
      const response = await app.request(`${API}/api/forge/overview`, {
        headers: { authorization: `Bearer ${schedulerToken}` },
      });
      expect(response.status).toBe(403);
    });

    test("another service client is not refused the same platform route", async () => {
      const response = await call("/resourceGroups", { bearer: otherToken });
      expect(response.status).toBe(200);
    });
  });

  describe("resolve: url target", () => {
    test("returns the URL, method, body and timeout", async () => {
      await createJob("acme", "resolve-url", urlJobBody());
      const body = await resolved("acme", "resolve-url");
      expect(body.url).toBe("https://example.com/cron?x=1");
      expect(body.method).toBe("POST");
      expect(body.body).toBe('{"ping":true}');
      expect(body.timeoutMs).toBe(45_000);
    });

    test("replaces @vault header references with secret values and keeps plain ones", async () => {
      await createJob("acme", "resolve-headers", urlJobBody());
      const body = await resolved("acme", "resolve-headers");
      expect(body.headers).toEqual({
        Authorization: "Bearer resolved-cron-token",
        "Content-Type": "application/json",
      });
      expect(secretReads).toEqual(["acme-kv/cron-token"]);
    });

    test("a disabled job is refused with a 409", async () => {
      await createJob(
        "acme",
        "resolve-disabled",
        urlJobBody({ enabled: false }),
      );
      expect((await resolve("acme", "resolve-disabled")).status).toBe(409);
    });

    test("a deleted job is refused with a 4xx and resolves no secret", async () => {
      await createJob("acme", "resolve-deleted", urlJobBody());
      await deleteJob("acme", "resolve-deleted");
      const response = await resolve("acme", "resolve-deleted");
      expect([404, 409]).toContain(response.status);
      expect(secretReads).toEqual([]);
    });

    test("a job that never existed is refused", async () => {
      const response = await resolve("acme", "never-existed");
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });

  describe("resolve: site target", () => {
    test("is target_unavailable (424) while the site has no healthy deployment", async () => {
      await createJob("acme", "site-down", siteJobBody());
      await db.delete(deployments).where(eq(deployments.targetId, acmeTarget));
      const response = await resolve("acme", "site-down");
      expect(response.status).toBe(424);
      expect(JSON.stringify(await response.json())).toContain(
        "target_unavailable",
      );
    });

    test("resolves to 127.0.0.1:<port><path> with the primary domain as Host", async () => {
      await db.delete(deployments).where(eq(deployments.targetId, acmeTarget));
      await liveDeployment(acmeTarget);
      await createJob(
        "acme",
        "site-up",
        siteJobBody({
          headers: {
            Authorization: {
              kind: "vault",
              vault: "acme-kv",
              secret: "cron-token",
            },
          },
          body: "sweep",
        }),
      );
      const body = await resolved("acme", "site-up");
      expect(body.url).toBe(`http://127.0.0.1:${SITE_PORT}/api/cron/sweep`);
      expect(body.method).toBe("POST");
      expect(body.body).toBe("sweep");
      expect(body.headers.Host ?? body.headers.host).toBe(PRIMARY_HOST);
      expect(body.headers.Authorization).toBe("Bearer resolved-cron-token");
    });

    test("uses the configured site host instead of loopback", async () => {
      await db.delete(deployments).where(eq(deployments.targetId, acmeTarget));
      await liveDeployment(acmeTarget);
      await createJob("acme", "site-host", siteJobBody());
      const body = await resolveJobRun(
        { ...resolveDeps, siteHost: "10.20.30.40" },
        jobParsed("acme", "site-host"),
        { trigger: "schedule", attempt: 1 },
      );
      expect(body.url).toBe(`http://10.20.30.40:${SITE_PORT}/api/cron/sweep`);
    });

    test("resolveJobRun raises SchedulerTargetUnavailableError with no deployment", async () => {
      await createJob("acme", "site-down-direct", siteJobBody());
      await db.delete(deployments).where(eq(deployments.targetId, acmeTarget));
      await expect(
        resolveJobRun(resolveDeps, jobParsed("acme", "site-down-direct"), {
          trigger: "schedule",
          attempt: 1,
        }),
      ).rejects.toBeInstanceOf(SchedulerTargetUnavailableError);
    });
  });

  describe("resolve and exec: exec target", () => {
    async function execTarget(name: string, command: string[], shell = false) {
      await db.delete(deployments).where(eq(deployments.targetId, acmeTarget));
      const deploymentId = await liveDeployment(acmeTarget);
      await createJob("acme", name, execJobBody(command, shell));
      const body = await resolved("acme", name);
      const authorization =
        body.headers.Authorization ?? body.headers.authorization ?? "";
      return { body, authorization, deploymentId };
    }

    test("resolves to the internal exec route with a ticket bearer", async () => {
      const { body, authorization } = await execTarget("exec-route", [
        "bun",
        "run",
        "sweep",
      ]);
      expect(body.url).toBe(
        `${API}/platform/v1/internal/scheduler/jobs/${encodedJob("acme", "exec-route")}/exec`,
      );
      expect(body.method).toBe("POST");
      expect(authorization.startsWith("Bearer ")).toBe(true);
      expect(authorization.length).toBeGreaterThan("Bearer ".length + 16);
    });

    test("the ticket runs the job's argv in the slot's live container", async () => {
      const { body, authorization, deploymentId } = await execTarget(
        "exec-run",
        ["bun", "run", "sweep"],
      );
      const response = await execWith(body.url, authorization);
      expect(response.status).toBe(200);
      expect(runner.inputs.length).toBe(1);
      expect(runner.inputs[0]?.containerId).toBe(SITE_CONTAINER);
      expect(runner.inputs[0]?.deploymentId).toBe(deploymentId);
      expect(runner.inputs[0]?.command).toEqual(["bun", "run", "sweep"]);
      expect(runner.inputs[0]?.timeoutMs).toBe(20_000);
    });

    test("shell true hands the joined command to /bin/sh -c", async () => {
      const { body, authorization } = await execTarget(
        "exec-shell",
        ["echo", "hi", "|", "wc", "-c"],
        true,
      );
      await execWith(body.url, authorization);
      expect(runner.inputs[0]?.command).toEqual([
        "/bin/sh",
        "-c",
        "echo hi | wc -c",
      ]);
    });

    test("exit 0 answers 200 with exitCode and output", async () => {
      runner.next = { exitCode: 0, output: "swept 3\n", timedOut: false };
      const { body, authorization } = await execTarget("exec-ok", ["true"]);
      const response = await execWith(body.url, authorization);
      expect(response.status).toBe(200);
      const result = schedulerExecResponseSchema.parse(await response.json());
      expect(result.exitCode).toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain("swept 3");
    });

    test("a non-zero exit answers 500", async () => {
      runner.next = { exitCode: 2, output: "nope\n", timedOut: false };
      const { body, authorization } = await execTarget("exec-fail", ["false"]);
      const response = await execWith(body.url, authorization);
      expect(response.status).toBe(500);
      expect(
        schedulerExecResponseSchema.parse(await response.json()).exitCode,
      ).toBe(2);
    });

    test("a deadline overrun answers 504", async () => {
      runner.next = { exitCode: null, output: "partial", timedOut: true };
      const { body, authorization } = await execTarget("exec-timeout", [
        "sleep",
        "99",
      ]);
      const response = await execWith(body.url, authorization);
      expect(response.status).toBe(504);
      expect(
        schedulerExecResponseSchema.parse(await response.json()).exitCode,
      ).toBeNull();
    });

    test("each output is at most 16 KB", async () => {
      runner.next = {
        exitCode: 0,
        output: "é".repeat(40_000),
        timedOut: false,
      };
      const { body, authorization } = await execTarget("exec-big", ["yes"]);
      const result = schedulerExecResponseSchema.parse(
        await (await execWith(body.url, authorization)).json(),
      );
      const encoder = new TextEncoder();
      expect(encoder.encode(result.stdout).length).toBeLessThanOrEqual(16_384);
      expect(encoder.encode(result.stderr).length).toBeLessThanOrEqual(16_384);
      expect(result.stdout.length + result.stderr.length).toBeGreaterThan(0);
    });

    test("no ticket answers 401 and runs nothing", async () => {
      const { body } = await execTarget("exec-no-ticket", ["true"]);
      const response = await execWith(body.url, null);
      expect(response.status).toBe(401);
      expect(runner.inputs).toEqual([]);
    });

    test("a made-up ticket answers 401", async () => {
      const { body } = await execTarget("exec-bad-ticket", ["true"]);
      const response = await execWith(
        body.url,
        "Bearer not-a-real-ticket-value-000000",
      );
      expect(response.status).toBe(401);
      expect(runner.inputs).toEqual([]);
    });

    test("a ticket is single-use", async () => {
      const { body, authorization } = await execTarget("exec-reuse", ["true"]);
      expect((await execWith(body.url, authorization)).status).toBe(200);
      expect((await execWith(body.url, authorization)).status).toBe(401);
      expect(runner.inputs.length).toBe(1);
    });

    test("a ticket for one job is refused on another job's exec route", async () => {
      const first = await execTarget("exec-ticket-a", ["true"]);
      await createJob("acme", "exec-ticket-b", execJobBody(["true"]));
      const otherUrl = `${API}/platform/v1/internal/scheduler/jobs/${encodedJob("acme", "exec-ticket-b")}/exec`;
      const response = await execWith(otherUrl, first.authorization);
      expect(response.status).toBe(401);
      expect(runner.inputs).toEqual([]);
    });

    test("the scheduler's OAuth token is not a ticket", async () => {
      const { body } = await execTarget("exec-oauth", ["true"]);
      const response = await execWith(body.url, `Bearer ${schedulerToken}`);
      expect(response.status).toBe(401);
      expect(runner.inputs).toEqual([]);
    });
  });

  describe("run now", () => {
    test("triggers picron and answers started true", async () => {
      await createJob("acme", "run-now", urlJobBody());
      const response = await call(`${jobPath("acme", "run-now")}/run`, {
        method: "POST",
      });
      expect(response.status).toBe(200);
      expect(runJobResponseSchema.parse(await response.json()).started).toBe(
        true,
      );
      expect(picron.triggers).toEqual([jobPath("acme", "run-now")]);
    });

    test("a run picron skips answers started false and is not an error", async () => {
      await createJob("acme", "run-skipped", urlJobBody());
      picron.skipNextTrigger = true;
      const response = await call(`${jobPath("acme", "run-skipped")}/run`, {
        method: "POST",
      });
      expect(response.status).toBe(200);
      expect(runJobResponseSchema.parse(await response.json()).started).toBe(
        false,
      );
    });

    test("a disabled job answers 409 JOB_DISABLED and triggers nothing", async () => {
      await createJob("acme", "run-disabled", urlJobBody({ enabled: false }));
      const response = await call(`${jobPath("acme", "run-disabled")}/run`, {
        method: "POST",
      });
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe("JOB_DISABLED");
      expect(picron.triggers).toEqual([]);
    });
  });

  describe("runs", () => {
    test("maps picron's history onto the runs shape", async () => {
      await createJob("acme", "runs-map", urlJobBody());
      picron.histories.set(jobPath("acme", "runs-map"), [
        picronRunSchema.parse({
          id: "run-2",
          started_at: "2026-12-10T06:05:00Z",
          duration_ms: 1_500,
          status: "failed",
          http_status: 502,
          error: "bad gateway",
          attempt: 2,
          trigger: "manual",
          response: "upstream down",
          attempts: [
            {
              id: "run-2",
              started_at: "2026-12-10T06:05:00Z",
              duration_ms: 700,
              status: "failed",
              http_status: 502,
              error: "bad gateway",
              attempt: 1,
              trigger: "manual",
              response: "upstream down",
            },
            {
              id: "run-2",
              started_at: "2026-12-10T06:05:01Z",
              duration_ms: 800,
              status: "failed",
              http_status: 502,
              error: "bad gateway",
              attempt: 2,
              trigger: "manual",
              response: "upstream down",
            },
          ],
        }),
        picronRunSchema.parse({
          id: "run-1",
          started_at: "2026-12-10T06:00:00Z",
          duration_ms: 90,
          status: "success",
          http_status: 200,
          error: "",
          attempt: 1,
          trigger: "schedule",
          response: "ok",
          attempts: [],
        }),
      ]);
      const response = await call(`${jobPath("acme", "runs-map")}/runs`);
      expect(response.status).toBe(200);
      const { value } = schedulerRunListSchema.parse(await response.json());
      expect(
        value.map((entry) => ({
          ...entry,
          startedAt: new Date(entry.startedAt).toISOString(),
          attempts: entry.attempts.map((attempt) => ({
            ...attempt,
            startedAt: new Date(attempt.startedAt).toISOString(),
          })),
        })),
      ).toEqual([
        {
          id: "run-2",
          startedAt: "2026-12-10T06:05:00.000Z",
          durationMs: 1_500,
          status: "failed",
          httpStatus: 502,
          error: "bad gateway",
          attempt: 2,
          trigger: "manual",
          response: "upstream down",
          attempts: [
            {
              attempt: 1,
              startedAt: "2026-12-10T06:05:00.000Z",
              durationMs: 700,
              status: "failed",
              httpStatus: 502,
              error: "bad gateway",
              response: "upstream down",
            },
            {
              attempt: 2,
              startedAt: "2026-12-10T06:05:01.000Z",
              durationMs: 800,
              status: "failed",
              httpStatus: 502,
              error: "bad gateway",
              response: "upstream down",
            },
          ],
        },
        {
          id: "run-1",
          startedAt: "2026-12-10T06:00:00.000Z",
          durationMs: 90,
          status: "success",
          httpStatus: 200,
          error: null,
          attempt: 1,
          trigger: "schedule",
          response: "ok",
          attempts: [],
        },
      ]);
    });

    test("attempts are listed oldest first whatever order picron sends", async () => {
      await createJob("acme", "runs-order", urlJobBody());
      const attempt = (n: number, at: string) => ({
        id: "run-9",
        started_at: at,
        duration_ms: 100 * n,
        status: n === 3 ? "success" : "failed",
        http_status: n === 3 ? 200 : 500,
        error: n === 3 ? "" : "boom",
        attempt: n,
        trigger: "schedule",
        response: "",
      });
      picron.histories.set(jobPath("acme", "runs-order"), [
        picronRunSchema.parse({
          ...attempt(3, "2026-12-10T07:00:20Z"),
          attempts: [
            attempt(3, "2026-12-10T07:00:20Z"),
            attempt(1, "2026-12-10T07:00:00Z"),
            attempt(2, "2026-12-10T07:00:10Z"),
          ],
        }),
      ]);
      const response = await call(`${jobPath("acme", "runs-order")}/runs`);
      const { value } = schedulerRunListSchema.parse(await response.json());
      expect(value[0]?.attempts.map((entry) => entry.attempt)).toEqual([
        1, 2, 3,
      ]);
    });

    test("a job with no history has no runs", async () => {
      await createJob("acme", "runs-empty", urlJobBody());
      const response = await call(`${jobPath("acme", "runs-empty")}/runs`);
      expect(response.status).toBe(200);
      expect(schedulerRunListSchema.parse(await response.json()).value).toEqual(
        [],
      );
    });

    test("an unknown job answers 404", async () => {
      const response = await call(`${jobPath("acme", "runs-unknown")}/runs`);
      expect(response.status).toBe(404);
    });
  });
});
