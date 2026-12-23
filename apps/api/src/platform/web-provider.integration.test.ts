import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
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
  deployDomains,
  deployEnvironments,
  deployments,
  deployTargets,
  type Folder,
  folders,
  kvSecrets,
  kvSecretVersions,
  kvVaults,
  projects,
  resourceConnections,
  resources,
  rmActivity,
  rmLocks,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core/db/schema";
import {
  CloudflareDnsClient,
  type CloudflareDnsRecord,
} from "@repo/cloud-core/deploy";
import {
  createDataProvider,
  createProviderRegistry,
  createRootKeyRing,
  createWebProvider,
  type Scheduler,
  syncDomainRowsForTarget,
} from "@repo/cloud-core/platform";
import {
  apiErrorResponseSchema,
  type DbType,
  type DeployDomain,
  type DeployTarget,
  deployDomainSchema,
  deployTargetListEntrySchema,
  deployTargetSchema,
  forgeDeploymentDetailSchema,
} from "@repo/schemas/cloud";
import {
  acceptedWriteSchema,
  domainSchema,
  formatResourceId,
  operationSchema,
  platformErrorResponseSchema,
  type ResourceType,
  resourceReferenceSchema,
  type SettingValue,
  settingsSchema,
  siteSchema,
} from "@repo/schemas/platform";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { ForgeOps } from "../deploy/ops";
import { DeployAgentProxy } from "../deploy/proxy";
import { deployRoutes } from "../deploy/routes";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy and legacy resource tables are
 * truncated.
 *
 * The web provider is wired exactly as a host with a deploy agent wires it:
 * the site operations and route republishing come from the real deploy
 * routes. The boundaries faked are the deploy agent (a fetch stub behind the
 * real proxy), Cloudflare DNS (an in-memory zone behind the real client),
 * GitHub (absent), the storage root and the data engines. The scheduler is
 * manual so an accepted operation runs only when a test drains it.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const ZONE = "denizlg24.com";
const GROUP = "web";

const SITE: ResourceType = "Deniz.Web/sites";
const DOMAIN: ResourceType = "Deniz.Web/sites/domains";
const SETTINGS: ResourceType = "Deniz.Web/sites/settings";
const SLOT: ResourceType = "Deniz.Web/sites/slots";
const DEPLOYMENT: ResourceType = "Deniz.Web/sites/deployments";
const PG: ResourceType = "Deniz.Data/postgresDatabases";

function siteId(name: string): string {
  return formatResourceId({ group: GROUP, type: SITE, names: [name] });
}
function domainId(site: string, hostname: string): string {
  return formatResourceId({
    group: GROUP,
    type: DOMAIN,
    names: [site, hostname],
  });
}
function settingsId(site: string, name = "default"): string {
  return formatResourceId({
    group: GROUP,
    type: SETTINGS,
    names: [site, name],
  });
}

type ProvisionTarget = Parameters<Provisioner["provision"]>[0];
type DeprovisionTarget = Parameters<Provisioner["deprovision"]>[0];

class FakeProvisioner implements Provisioner {
  readonly provisioned: ProvisionTarget[] = [];
  readonly deprovisioned: DeprovisionTarget[] = [];

  constructor(readonly type: DbType) {}

  async provision(target: ProvisionTarget): Promise<void> {
    this.provisioned.push(target);
  }

  async deprovision(target: DeprovisionTarget): Promise<void> {
    this.deprovisioned.push(target);
  }
}

class FakeSearch implements SearchKeyClient {
  readonly created: string[] = [];
  readonly deleted: string[] = [];

  async createKey(): Promise<{ key: string; uid: string }> {
    const uid = crypto.randomUUID();
    this.created.push(uid);
    return { key: `key-${uid}`, uid };
  }

  async deleteKey(uid: string): Promise<unknown> {
    this.deleted.push(uid);
    return {};
  }
}

class MemoryRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

interface AgentCall {
  method: string;
  path: string;
}

/** The deploy agent: answers every call with an empty success and records it. */
function fakeAgentFetch(calls: AgentCall[]): typeof fetch {
  const handler = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    calls.push({
      method: request.method,
      path: new URL(request.url).pathname,
    });
    return Response.json({});
  };
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

const dnsRecordInputSchema = z.object({
  name: z.string(),
  type: z.string().default("CNAME"),
  content: z.string().default(""),
  proxied: z.boolean().default(true),
  comment: z.string().nullable().default(null),
});

/**
 * Cloudflare's DNS records API over an in-memory zone, so zone hostnames get a
 * record and go live the way they do in production.
 */
class FakeCloudflareZone {
  readonly records = new Map<string, CloudflareDnsRecord>();

  readonly fetch: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const match = /\/dns_records(?:\/([^/]+))?$/.exec(url.pathname);
      if (match === null) return this.envelope(null, 404);
      const recordId = match[1];
      if (recordId === undefined && request.method === "GET") {
        const name = url.searchParams.get("name");
        const all = [...this.records.values()].filter(
          (record) => name === null || record.name === name,
        );
        return this.envelope(all);
      }
      if (recordId === undefined && request.method === "POST") {
        const input = dnsRecordInputSchema.parse(await request.json());
        const record: CloudflareDnsRecord = {
          id: crypto.randomUUID().replaceAll("-", ""),
          ...input,
        };
        this.records.set(record.id, record);
        return this.envelope(record);
      }
      if (recordId !== undefined && request.method === "DELETE") {
        this.records.delete(recordId);
        return this.envelope({ id: recordId });
      }
      if (recordId !== undefined) {
        const record = this.records.get(recordId);
        return record === undefined
          ? this.envelope(null, 404)
          : this.envelope(record);
      }
      return this.envelope(null, 405);
    },
    { preconnect: fetch.preconnect },
  );

  private envelope(result: unknown, status = 200): Response {
    const ok = status < 400;
    return Response.json(
      {
        success: ok,
        errors: ok ? [] : [{ code: status, message: "fake cloudflare" }],
        messages: [],
        result,
        result_info: Array.isArray(result)
          ? {
              page: 1,
              per_page: 5000,
              count: result.length,
              total_count: result.length,
              total_pages: 1,
            }
          : undefined,
      },
      { status },
    );
  }
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

const targetListSchema = z.object({
  data: z.array(deployTargetListEntrySchema),
});
const targetEnvelopeSchema = z.object({ data: deployTargetSchema });
const createdTargetSchema = z.object({
  data: deployTargetSchema,
  warning: z.string().optional(),
});
const domainListSchema = z.object({ data: z.array(deployDomainSchema) });
const referenceListSchema = z.object({
  value: z.array(resourceReferenceSchema),
});

interface Call {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** The deploy target configuration a site describes, without its identity. */
function targetConfig(target: DeployTarget) {
  return {
    repoOwner: target.repoOwner,
    repoName: target.repoName,
    productionBranch: target.productionBranch,
    rootDirectory: target.rootDirectory,
    framework: target.framework,
    builder: target.builder,
    runtime: target.runtime,
    runtimeVersion: target.runtimeVersion,
    dockerfilePath: target.dockerfilePath,
    installCommand: target.installCommand,
    buildCommand: target.buildCommand,
    startCommand: target.startCommand,
    healthPath: target.healthPath,
    healthTimeoutMs: target.healthTimeoutMs,
    memoryReservationMb: target.memoryReservationMb,
    memoryLimitMb: target.memoryLimitMb,
    memoryCeilingMb: target.memoryCeilingMb,
    cpuLimit: target.cpuLimit,
    autoDeploy: target.autoDeploy,
    previewDeploys: target.previewDeploys,
    pausedAt: target.pausedAt,
  };
}

describeDb("Deniz.Web provider through /platform/v1", () => {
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
  const kms = createRootKeyRing(new Map([["root-1", randomBytes(32)]]));

  const agentCalls: AgentCall[] = [];
  const agent = new DeployAgentProxy({
    baseUrl: "http://forge-agent.test:4010",
    token: "a".repeat(48),
    fetchImplementation: fakeAgentFetch(agentCalls),
  });
  const zone = new FakeCloudflareZone();
  const forgeOps = new ForgeOps({
    db,
    agent,
    dns: new CloudflareDnsClient({
      config: {
        apiToken: "fake-cloudflare-token",
        zoneId: "fake-zone-id",
        zoneName: ZONE,
        tunnelId: "fake-tunnel-id",
      },
      fetchImplementation: zone.fetch,
    }),
    customHostnames: null,
    zoneName: ZONE,
    github: null,
  });
  const postgres = new FakeProvisioner("postgres");
  const provisioners = createProvisionerRegistry([
    postgres,
    new FakeProvisioner("mongodb"),
    new FakeProvisioner("redis"),
  ]);
  const search = new FakeSearch();

  async function ensureProjectRoot(project: {
    id: string;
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
    envEncryptionKey: "web-provider-test-env-encryption-key-32-bytes",
    kms,
    databaseEncryptionSecret: "web-provider-test-database-encryption-secret",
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
    s3CredentialEncryptionKey: "web-provider-test-s3-credential-key-32-bytes",
    storage: { ensureProjectRoot },
    provisioners,
    meili: search,
  });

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

  const app = createCloudApiApp({
    auth,
    db,
    isProduction: true,
    rateLimitStore: new MemoryRateLimitStore(),
    trustedOrigins: [],
    deploy,
    resourceManager: resourceManagerRoutes({
      db,
      kms,
      providers: createProviderRegistry([
        createWebProvider({
          sites: deploy.siteOperations,
          domainContext: forgeOps.domainContext,
          republishRoutes: deploy.republishSiteRoutes,
        }),
        createDataProvider({
          registry: provisioners,
          encryptionSecret: "web-provider-test-database-encryption-secret",
          search,
        }),
      ]),
      schedule,
    }),
    forge: forgeManagementRoutes({
      db,
      monitor: new ForgeMonitor({ db, deployAgent: null }),
      previewShareSecret: "web-provider-preview-share-secret-32-bytes",
    }),
  });

  let superCookie = "";
  let ownerId = "";
  const projectIds = new Map<string, string>();

  async function seedOwner(username: string): Promise<{
    cookie: string;
    id: string;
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
    return { cookie: cookieHeader(signIn.headers), id };
  }

  async function seedProject(slug: string): Promise<string> {
    const [project] = await db
      .insert(projects)
      .values({ name: slug, slug, ownerId })
      .returning({ id: projects.id });
    if (project === undefined) throw new Error(`no project ${slug}`);
    projectIds.set(slug, project.id);
    return project.id;
  }

  function projectId(slug: string): string {
    const id = projectIds.get(slug);
    if (id === undefined) throw new Error(`no seeded project ${slug}`);
    return id;
  }

  async function call(
    path: string,
    { method = "GET", body, headers = {} }: Call = {},
  ): Promise<Response> {
    const all: Record<string, string> = { cookie: superCookie, ...headers };
    if (body !== undefined) all["content-type"] = "application/json";
    return await app.request(`${BASE}${path}`, {
      method,
      headers: all,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function forge(
    path: string,
    { method = "GET", body }: Call = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { cookie: superCookie };
    if (body !== undefined) headers["content-type"] = "application/json";
    return await app.request(`${API}/api/deploy${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function expectError(
    response: Response,
    status: number,
    code?: string,
  ): Promise<void> {
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith(`${status} `);
    const body = platformErrorResponseSchema.parse(JSON.parse(text));
    if (code !== undefined) expect(body.error.code).toBe(code);
    expect(body.error.message.length).toBeGreaterThan(0);
  }

  async function putGroup(name: string): Promise<void> {
    const response = await call(`/resourceGroups/${name}`, {
      method: "PUT",
      body: {},
    });
    expect([200, 201]).toContain(response.status);
  }

  async function operationStatus(id: string) {
    const response = await call(`/operations/${id}`);
    expect(response.status).toBe(200);
    return operationSchema.parse(await response.json());
  }

  /** PUTs a site, expects the 202, settles it and checks it succeeded. */
  async function createSite(
    name: string,
    properties: Record<string, unknown>,
  ): Promise<void> {
    const response = await call(siteId(name), {
      method: "PUT",
      body: { properties },
    });
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("202 ");
    const accepted = acceptedWriteSchema.parse(JSON.parse(text));
    await drain();
    const op = await operationStatus(accepted.operation.id);
    expect(`${op.status} ${JSON.stringify(op.error)}`).toBe("Succeeded null");
  }

  async function readSite(name: string) {
    const response = await call(siteId(name));
    expect(response.status).toBe(200);
    return siteSchema.parse(await response.json());
  }

  async function listTargets() {
    const response = await forge("/targets");
    expect(response.status).toBe(200);
    return targetListSchema.parse(await response.json()).data;
  }

  async function targetNamed(
    projectSlug: string,
    name: string,
  ): Promise<DeployTarget | undefined> {
    const entry = (await listTargets()).find(
      (target) => target.projectSlug === projectSlug && target.name === name,
    );
    if (entry === undefined) return undefined;
    return await readTarget(entry.id);
  }

  async function requireTarget(
    projectSlug: string,
    name: string,
  ): Promise<DeployTarget> {
    const target = await targetNamed(projectSlug, name);
    if (target === undefined)
      throw new Error(`no target ${name} in ${projectSlug}`);
    return target;
  }

  async function readTarget(id: string): Promise<DeployTarget> {
    const response = await forge(`/targets/${id}`);
    expect(response.status).toBe(200);
    return targetEnvelopeSchema.parse(await response.json()).data;
  }

  async function domainsOf(targetId: string): Promise<DeployDomain[]> {
    const response = await forge(`/targets/${targetId}/domains`);
    expect(response.status).toBe(200);
    return domainListSchema.parse(await response.json()).data;
  }

  async function readDomain(site: string, hostname: string) {
    const response = await call(domainId(site, hostname));
    expect(response.status).toBe(200);
    return domainSchema.parse(await response.json());
  }

  async function postTarget(body: Record<string, unknown>) {
    const response = await forge("/targets", { method: "POST", body });
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("201 ");
    return createdTargetSchema.parse(JSON.parse(text)).data;
  }

  async function references(id: string, direction = "inbound") {
    const response = await call(`${id}/references?direction=${direction}`);
    expect(response.status).toBe(200);
    return referenceListSchema.parse(await response.json()).value;
  }

  async function registryRowsNamed(type: ResourceType, name: string) {
    return await db
      .select({ id: rmResources.id, deletedAt: rmResources.deletedAt })
      .from(rmResources)
      .where(and(eq(rmResources.type, type), eq(rmResources.name, name)));
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployDomains}, ${deployTargets}, ${resourceConnections}, ${resources}, ${projects}, ${folders}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    const owner = await seedOwner("web-owner");
    superCookie = owner.cookie;
    ownerId = owner.id;
    for (const slug of [
      "web-alpha",
      "web-twin",
      "web-legacy",
      "web-upd",
      "web-del",
      "web-dom",
      "web-set",
      "web-plat",
      "web-ro",
      "web-cmd",
      "web-sync",
      "web-url",
      "web-tdom",
    ]) {
      await seedProject(slug);
    }
    await putGroup(GROUP);
  });

  afterAll(async () => {
    pending.length = 0;
    await db.$client.end({ timeout: 5 });
  });

  describe("sites: create", () => {
    const NAME = "alpha-web";

    test("PUT answers 202 with an operation and a Creating site, and the operation succeeds", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: {
          properties: {
            projectSlug: "web-alpha",
            repository: { owner: "denizlg24", name: "alpha" },
          },
        },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("202 ");
      const accepted = acceptedWriteSchema.parse(JSON.parse(text));
      expect(response.headers.get("operation-location")).toBe(
        `/platform/v1/operations/${accepted.operation.id}`,
      );
      expect(accepted.operation.status).toBe("Accepted");
      expect(accepted.resource?.provisioningState).toBe("Creating");

      await drain();
      const op = await operationStatus(accepted.operation.id);
      expect(`${op.status} ${JSON.stringify(op.error)}`).toBe("Succeeded null");
      expect((await readSite(NAME)).provisioningState).toBe("Succeeded");
    });

    test("productionBranch defaults to main", async () => {
      const site = await readSite(NAME);
      expect(site.properties.repository).toEqual({
        owner: "denizlg24",
        name: "alpha",
        productionBranch: "main",
      });
      const target = await requireTarget("web-alpha", NAME);
      expect(target.productionBranch).toBe("main");
    });

    test("a deploy target with the resource's name exists in the named project", async () => {
      const target = await requireTarget("web-alpha", NAME);
      expect(target.projectId).toBe(projectId("web-alpha"));
      expect(target.projectSlug).toBe("web-alpha");
      expect(target.repoOwner).toBe("denizlg24");
      expect(target.repoName).toBe("alpha");
    });

    test("the site reports the target's settings with the create defaults", async () => {
      const site = await readSite(NAME);
      const target = await requireTarget("web-alpha", NAME);
      expect(site.properties).toEqual({
        projectSlug: "web-alpha",
        repository: {
          owner: "denizlg24",
          name: "alpha",
          productionBranch: "main",
        },
        rootDirectory: null,
        framework: null,
        builder: "auto",
        runtime: null,
        runtimeVersion: null,
        installCommand: null,
        buildCommand: null,
        startCommand: null,
        dockerfilePath: null,
        healthPath: "/",
        healthTimeoutMs: 90_000,
        memoryReservationMb: 256,
        memoryLimitMb: null,
        cpuLimit: 10,
        autoDeploy: true,
        previewDeploys: true,
        productionTrigger: "push",
        pausedAt: null,
      });
      expect(target.builder).toBe("auto");
      expect(target.healthPath).toBe("/");
      expect(target.healthTimeoutMs).toBe(90_000);
      expect(target.memoryReservationMb).toBe(256);
      expect(target.memoryLimitMb).toBeNull();
      expect(target.cpuLimit).toBe(10);
      expect(target.autoDeploy).toBe(true);
      expect(target.previewDeploys).toBe(true);
      expect(target.pausedAt).toBeNull();
    });

    test("the generated primary domain exists and appears as a registry child domain", async () => {
      const target = await requireTarget("web-alpha", NAME);
      const domains = await domainsOf(target.id);
      expect(domains).toHaveLength(1);
      const generated = domains[0];
      if (generated === undefined) throw new Error("no generated domain");
      expect(generated.origin).toBe("generated");
      expect(generated.isPrimary).toBe(true);
      expect(generated.hostname.endsWith(`.${ZONE}`)).toBe(true);

      const child = await readDomain(NAME, generated.hostname);
      expect(child.properties.hostname).toBe(generated.hostname);
      expect(child.properties.origin).toBe("generated");
      expect(child.properties.isPrimary).toBe(true);
      expect(child.properties.mode).toBe(generated.mode);
      expect(child.properties.status).toBe(generated.status);
    });

    test("the site's children list includes the generated domain", async () => {
      const response = await call(
        `/resourceGroups/${GROUP}/resources?children=true`,
      );
      expect(response.status).toBe(200);
      const ids = z
        .object({ value: z.array(z.object({ id: z.string() })) })
        .parse(await response.json())
        .value.map((resource) => resource.id);
      const target = await requireTarget("web-alpha", NAME);
      const hostnames = (await domainsOf(target.id)).map(
        (domain) => domain.hostname,
      );
      expect(hostnames).toHaveLength(1);
      expect(ids).toContain(siteId(NAME));
      expect(ids).toContain(domainId(NAME, hostnames[0] ?? ""));
    });

    test("creates the same deploy target configuration as POST /api/deploy/targets", async () => {
      await createSite("twin-site", {
        projectSlug: "web-twin",
        repository: {
          owner: "denizlg24",
          name: "twin",
          productionBranch: "trunk",
        },
        healthPath: "/healthz",
        memoryReservationMb: 384,
        cpuLimit: 3,
        previewDeploys: false,
      });
      const viaSite = await requireTarget("web-twin", "twin-site");
      const viaForge = await postTarget({
        projectId: projectId("web-twin"),
        name: "twin-forge",
        repoOwner: "denizlg24",
        repoName: "twin",
        productionBranch: "trunk",
        healthPath: "/healthz",
        memoryReservationMb: 384,
        cpuLimit: 3,
        previewDeploys: false,
        hostname: "twin-forge",
      });
      expect(targetConfig(viaSite)).toEqual(targetConfig(viaForge));
    });

    test("a missing projectSlug is 400 INVALID_PROPERTIES and creates nothing", async () => {
      await expectError(
        await call(siteId("no-project"), {
          method: "PUT",
          body: {
            properties: { repository: { owner: "denizlg24", name: "x" } },
          },
        }),
        400,
        "INVALID_PROPERTIES",
      );
      expect(pending).toHaveLength(0);
      await expectError(
        await call(siteId("no-project")),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });

    test("a missing repository is 400 INVALID_PROPERTIES", async () => {
      await expectError(
        await call(siteId("no-repo"), {
          method: "PUT",
          body: { properties: { projectSlug: "web-alpha" } },
        }),
        400,
        "INVALID_PROPERTIES",
      );
      expect(pending).toHaveLength(0);
    });

    test("a repository without a name is 400 INVALID_PROPERTIES", async () => {
      await expectError(
        await call(siteId("no-repo-name"), {
          method: "PUT",
          body: {
            properties: {
              projectSlug: "web-alpha",
              repository: { owner: "denizlg24" },
            },
          },
        }),
        400,
        "INVALID_PROPERTIES",
      );
      expect(pending).toHaveLength(0);
    });

    test("an unknown property is 400 UNKNOWN_PROPERTY", async () => {
      await expectError(
        await call(siteId("unknown-prop"), {
          method: "PUT",
          body: {
            properties: {
              projectSlug: "web-alpha",
              repository: { owner: "denizlg24", name: "x" },
              preDeployHook: "bun run migrate",
            },
          },
        }),
        400,
        "UNKNOWN_PROPERTY",
      );
      expect(pending).toHaveLength(0);
    });

    test("a create with a health timeout stores it on the site and the target", async () => {
      await createSite("slow-boot", {
        projectSlug: "web-alpha",
        repository: { owner: "denizlg24", name: "slow" },
        healthTimeoutMs: 180_000,
      });
      expect((await readSite("slow-boot")).properties.healthTimeoutMs).toBe(
        180_000,
      );
      expect(
        (await requireTarget("web-alpha", "slow-boot")).healthTimeoutMs,
      ).toBe(180_000);
    });

    test("an out-of-range health timeout on create is 400 INVALID_PROPERTIES and creates nothing", async () => {
      await expectError(
        await call(siteId("slow-health"), {
          method: "PUT",
          body: {
            properties: {
              projectSlug: "web-alpha",
              repository: { owner: "denizlg24", name: "x" },
              healthTimeoutMs: 1_000,
            },
          },
        }),
        400,
        "INVALID_PROPERTIES",
      );
      expect(pending).toHaveLength(0);
      await expectError(
        await call(siteId("slow-health")),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });

    test("a pausedAt on create is a 400", async () => {
      await expectError(
        await call(siteId("paused-site"), {
          method: "PUT",
          body: {
            properties: {
              projectSlug: "web-alpha",
              repository: { owner: "denizlg24", name: "x" },
              pausedAt: "2026-12-01T00:00:00.000Z",
            },
          },
        }),
        400,
      );
      expect(pending).toHaveLength(0);
    });

    test("an existing target with that name in that project is 409 PHYSICAL_NAME_TAKEN", async () => {
      await postTarget({
        projectId: projectId("web-legacy"),
        name: "legacy-web",
        repoOwner: "denizlg24",
        repoName: "legacy",
      });
      const before = await listTargets();
      await expectError(
        await call(siteId("legacy-web"), {
          method: "PUT",
          body: {
            properties: {
              projectSlug: "web-legacy",
              repository: { owner: "denizlg24", name: "legacy" },
            },
          },
        }),
        409,
        "PHYSICAL_NAME_TAKEN",
      );
      expect(pending).toHaveLength(0);
      expect((await listTargets()).length).toBe(before.length);
      await expectError(
        await call(siteId("legacy-web")),
        404,
        "RESOURCE_NOT_FOUND",
      );
    });
  });

  describe("sites: update", () => {
    const NAME = "upd-web";

    beforeAll(async () => {
      await createSite(NAME, {
        projectSlug: "web-upd",
        repository: { owner: "denizlg24", name: "upd" },
      });
    });

    test("a PUT of build and runtime settings finishes inline with 200 and the target reflects each one", async () => {
      const changes = {
        rootDirectory: "apps/site",
        framework: "nextjs",
        builder: "dockerfile",
        runtime: "node",
        runtimeVersion: "22",
        healthPath: "/healthz",
        memoryReservationMb: 512,
        memoryLimitMb: 2048,
        cpuLimit: 2,
        autoDeploy: false,
        previewDeploys: false,
      } as const;
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: { properties: changes },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("200 ");
      expect(pending).toHaveLength(0);
      const site = siteSchema.parse(JSON.parse(text));
      expect(site.properties).toMatchObject(changes);

      const target = await requireTarget("web-upd", NAME);
      expect(target.rootDirectory).toBe("apps/site");
      expect(target.framework).toBe("nextjs");
      expect(target.builder).toBe("dockerfile");
      expect(target.runtime).toBe("node");
      expect(target.runtimeVersion).toBe("22");
      expect(target.healthPath).toBe("/healthz");
      expect(target.memoryReservationMb).toBe(512);
      expect(target.memoryLimitMb).toBe(2048);
      expect(target.memoryCeilingMb).toBe(2048);
      expect(target.cpuLimit).toBe(2);
      expect(target.autoDeploy).toBe(false);
      expect(target.previewDeploys).toBe(false);
    });

    test("a repository change moves the target to the new repository and branch", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: {
          properties: {
            repository: {
              owner: "denizlg24",
              name: "upd-renamed",
              productionBranch: "release",
            },
          },
        },
      });
      expect(response.status).toBe(200);
      const target = await requireTarget("web-upd", NAME);
      expect(target.repoOwner).toBe("denizlg24");
      expect(target.repoName).toBe("upd-renamed");
      expect(target.productionBranch).toBe("release");
      expect((await readSite(NAME)).properties.repository).toEqual({
        owner: "denizlg24",
        name: "upd-renamed",
        productionBranch: "release",
      });
    });

    test("a PATCH with If-Match updates the target too", async () => {
      const before = await readSite(NAME);
      const response = await call(siteId(NAME), {
        method: "PATCH",
        body: { properties: { healthPath: "/ready" } },
        headers: { "if-match": before.etag },
      });
      expect(response.status).toBe(200);
      expect((await requireTarget("web-upd", NAME)).healthPath).toBe("/ready");
    });

    test("a null memoryLimitMb hands the ceiling back to the derived value", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: { properties: { memoryReservationMb: 300, memoryLimitMb: null } },
      });
      expect(response.status).toBe(200);
      const target = await requireTarget("web-upd", NAME);
      expect(target.memoryReservationMb).toBe(300);
      expect(target.memoryLimitMb).toBeNull();
      expect(target.memoryCeilingMb).toBe(1200);
    });

    test("a bun runtime with a bun version is accepted", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: { properties: { runtime: "bun", runtimeVersion: "1.4.0" } },
      });
      expect(response.status).toBe(200);
      const target = await requireTarget("web-upd", NAME);
      expect(target.runtime).toBe("bun");
      expect(target.runtimeVersion).toBe("1.4.0");
    });

    test("a runtime version that belongs to the other runtime is a 400 and leaves the target as it was", async () => {
      const before = await requireTarget("web-upd", NAME);
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { runtime: "bun", runtimeVersion: "22" } },
        }),
        400,
      );
      const after = await requireTarget("web-upd", NAME);
      expect(targetConfig(after)).toEqual(targetConfig(before));
    });

    test("a refused runtime or memory combination leaves the site's etag, state and properties as they were", async () => {
      const refused: Record<string, unknown>[] = [
        { runtime: "bun", runtimeVersion: "24" },
        { memoryReservationMb: 2048, memoryLimitMb: 1024 },
      ];
      for (const properties of refused) {
        const before = await readSite(NAME);
        const response = await call(siteId(NAME), {
          method: "PUT",
          body: { properties },
        });
        expect(response.status).toBe(400);
        const after = await readSite(NAME);
        expect(after.etag).toBe(before.etag);
        expect(after.provisioningState).toBe("Succeeded");
        expect(after.provisioningError).toBeNull();
        expect(after.properties).toEqual(before.properties);
      }
    });

    test("a memory ceiling below the reservation is a 400 and changes nothing", async () => {
      const before = await requireTarget("web-upd", NAME);
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: {
            properties: { memoryReservationMb: 1024, memoryLimitMb: 512 },
          },
        }),
        400,
      );
      expect(targetConfig(await requireTarget("web-upd", NAME))).toEqual(
        targetConfig(before),
      );
    });

    test("a reservation below the 64 MB minimum is a 400 and changes nothing", async () => {
      const before = await requireTarget("web-upd", NAME);
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { memoryReservationMb: 32 } },
        }),
        400,
      );
      expect(targetConfig(await requireTarget("web-upd", NAME))).toEqual(
        targetConfig(before),
      );
    });

    test("changing projectSlug is 400 IMMUTABLE_PROPERTY and the target stays in its project", async () => {
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { projectSlug: "web-alpha" } },
        }),
        400,
        "IMMUTABLE_PROPERTY",
      );
      expect(await targetNamed("web-alpha", NAME)).toBeUndefined();
      expect((await requireTarget("web-upd", NAME)).projectSlug).toBe(
        "web-upd",
      );
    });

    test("setting pausedAt is 400 READ_ONLY_PROPERTY", async () => {
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { pausedAt: "2026-12-01T00:00:00.000Z" } },
        }),
        400,
        "READ_ONLY_PROPERTY",
      );
      expect((await requireTarget("web-upd", NAME)).pausedAt).toBeNull();
    });

    test("sending projectSlug and pausedAt at their current values is accepted", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: { properties: { projectSlug: "web-upd", pausedAt: null } },
      });
      expect(response.status).toBe(200);
    });

    test("an unknown property is 400 UNKNOWN_PROPERTY", async () => {
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { preDeployHook: "bun run migrate" } },
        }),
        400,
        "UNKNOWN_PROPERTY",
      );
    });

    test("a property of the wrong type is 400 INVALID_PROPERTIES", async () => {
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { cpuLimit: "two" } },
        }),
        400,
        "INVALID_PROPERTIES",
      );
    });

    test("a health timeout round-trips through the site and the target", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: { properties: { healthTimeoutMs: 240_000 } },
      });
      expect(response.status).toBe(200);
      expect((await readSite(NAME)).properties.healthTimeoutMs).toBe(240_000);
      expect((await requireTarget("web-upd", NAME)).healthTimeoutMs).toBe(
        240_000,
      );
    });

    test("the health timeout bounds 5000 and 600000 are both accepted", async () => {
      for (const healthTimeoutMs of [5_000, 600_000]) {
        const response = await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { healthTimeoutMs } },
        });
        expect(response.status).toBe(200);
        expect((await readSite(NAME)).properties.healthTimeoutMs).toBe(
          healthTimeoutMs,
        );
      }
    });

    test("a health timeout below 5000 is 400 INVALID_PROPERTIES and changes nothing", async () => {
      const before = (await readSite(NAME)).properties.healthTimeoutMs;
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { healthTimeoutMs: 4_999 } },
        }),
        400,
        "INVALID_PROPERTIES",
      );
      expect((await readSite(NAME)).properties.healthTimeoutMs).toBe(before);
    });

    test("a health timeout above 600000 is 400 INVALID_PROPERTIES", async () => {
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { healthTimeoutMs: 600_001 } },
        }),
        400,
        "INVALID_PROPERTIES",
      );
    });

    test("a fractional health timeout is 400 INVALID_PROPERTIES", async () => {
      await expectError(
        await call(siteId(NAME), {
          method: "PUT",
          body: { properties: { healthTimeoutMs: 90_000.5 } },
        }),
        400,
        "INVALID_PROPERTIES",
      );
    });
  });

  describe("sites: build commands", () => {
    const NAME = "cmd-web";
    const DOCKER = "cmd-docker";

    beforeAll(async () => {
      await createSite(NAME, {
        projectSlug: "web-cmd",
        repository: { owner: "denizlg24", name: "cmd" },
        installCommand: "bun install --frozen-lockfile",
        buildCommand: "bun run build",
      });
    });

    test("a create with install and build commands reads them back", async () => {
      const site = await readSite(NAME);
      expect(site.properties.installCommand).toBe(
        "bun install --frozen-lockfile",
      );
      expect(site.properties.buildCommand).toBe("bun run build");
      expect(site.properties.startCommand).toBeNull();
      expect(site.properties.dockerfilePath).toBeNull();
    });

    test("the backing target carries the commands the create set", async () => {
      const target = await requireTarget("web-cmd", NAME);
      expect(target.installCommand).toBe("bun install --frozen-lockfile");
      expect(target.buildCommand).toBe("bun run build");
      expect(target.startCommand).toBeNull();
      expect(target.dockerfilePath).toBeNull();
    });

    test("a PUT of a start command reads it back", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: { properties: { startCommand: "bun run start" } },
      });
      expect(response.status).toBe(200);
      expect((await readSite(NAME)).properties.startCommand).toBe(
        "bun run start",
      );
      expect((await requireTarget("web-cmd", NAME)).startCommand).toBe(
        "bun run start",
      );
    });

    test("a PUT of a null build command clears it", async () => {
      const response = await call(siteId(NAME), {
        method: "PUT",
        body: { properties: { buildCommand: null } },
      });
      expect(response.status).toBe(200);
      const site = await readSite(NAME);
      expect(site.properties.buildCommand).toBeNull();
      expect(site.properties.installCommand).toBe(
        "bun install --frozen-lockfile",
      );
      expect((await requireTarget("web-cmd", NAME)).buildCommand).toBeNull();
    });

    test("a PATCH of a null install command clears it", async () => {
      const before = await readSite(NAME);
      const response = await call(siteId(NAME), {
        method: "PATCH",
        body: { properties: { installCommand: null } },
        headers: { "if-match": before.etag },
      });
      expect(response.status).toBe(200);
      expect((await readSite(NAME)).properties.installCommand).toBeNull();
      expect((await requireTarget("web-cmd", NAME)).installCommand).toBeNull();
    });

    const refused: [string, Record<string, unknown>][] = [
      ["an absolute dockerfilePath", { dockerfilePath: "/Dockerfile" }],
      [
        "a dockerfilePath that climbs out with ..",
        { dockerfilePath: "../Dockerfile" },
      ],
      [
        "a dockerfilePath with .. in the middle",
        { dockerfilePath: "apps/../../Dockerfile" },
      ],
      ["an empty install command", { installCommand: "" }],
      ["an empty build command", { buildCommand: "" }],
      ["an empty start command", { startCommand: "" }],
    ];

    for (const [label, properties] of refused) {
      test(`an update with ${label} is 400 INVALID_PROPERTIES and changes nothing`, async () => {
        const before = await readSite(NAME);
        const targetBefore = await requireTarget("web-cmd", NAME);
        await expectError(
          await call(siteId(NAME), { method: "PUT", body: { properties } }),
          400,
          "INVALID_PROPERTIES",
        );
        const after = await readSite(NAME);
        expect(after.etag).toBe(before.etag);
        expect(after.properties).toEqual(before.properties);
        expect(targetConfig(await requireTarget("web-cmd", NAME))).toEqual(
          targetConfig(targetBefore),
        );
      });

      test(`a create with ${label} is 400 INVALID_PROPERTIES and creates nothing`, async () => {
        const name = "cmd-refused";
        await expectError(
          await call(siteId(name), {
            method: "PUT",
            body: {
              properties: {
                projectSlug: "web-cmd",
                repository: { owner: "denizlg24", name: "cmd-refused" },
                ...properties,
              },
            },
          }),
          400,
          "INVALID_PROPERTIES",
        );
        expect(pending).toHaveLength(0);
        await expectError(await call(siteId(name)), 404, "RESOURCE_NOT_FOUND");
        expect(await targetNamed("web-cmd", name)).toBeUndefined();
      });
    }

    test("a relative dockerfilePath is accepted and read back", async () => {
      await createSite(DOCKER, {
        projectSlug: "web-cmd",
        repository: { owner: "denizlg24", name: "cmd-docker" },
        builder: "dockerfile",
        dockerfilePath: "apps/site/Dockerfile",
      });
      expect((await readSite(DOCKER)).properties.dockerfilePath).toBe(
        "apps/site/Dockerfile",
      );
      expect((await requireTarget("web-cmd", DOCKER)).dockerfilePath).toBe(
        "apps/site/Dockerfile",
      );
    });

    test("a site row stored before the build commands existed reads them as null", async () => {
      const [row] = await db
        .select({ id: rmResources.id, properties: rmResources.properties })
        .from(rmResources)
        .where(and(eq(rmResources.type, SITE), eq(rmResources.name, DOCKER)));
      if (row === undefined) throw new Error("no site row");
      const legacy = Object.fromEntries(
        Object.entries(row.properties).filter(
          ([key]) =>
            ![
              "installCommand",
              "buildCommand",
              "startCommand",
              "dockerfilePath",
            ].includes(key),
        ),
      );
      await db
        .update(rmResources)
        .set({ properties: legacy })
        .where(eq(rmResources.id, row.id));
      await db
        .update(deployTargets)
        .set({ dockerfilePath: null })
        .where(
          eq(deployTargets.id, (await requireTarget("web-cmd", DOCKER)).id),
        );

      const site = await readSite(DOCKER);
      expect(site.properties.installCommand).toBeNull();
      expect(site.properties.buildCommand).toBeNull();
      expect(site.properties.startCommand).toBeNull();
      expect(site.properties.dockerfilePath).toBeNull();
    });
  });

  describe("sites: delete", () => {
    const NAME = "del-web";
    let targetId = "";
    let generated = "";

    beforeAll(async () => {
      await createSite(NAME, {
        projectSlug: "web-del",
        repository: { owner: "denizlg24", name: "del" },
      });
      const target = await requireTarget("web-del", NAME);
      targetId = target.id;
      generated = (await domainsOf(target.id))[0]?.hostname ?? "";
    });

    test("DELETE without ?confirm is 400 CONFIRMATION_REQUIRED", async () => {
      await expectError(
        await call(siteId(NAME), { method: "DELETE" }),
        400,
        "CONFIRMATION_REQUIRED",
      );
      expect((await readTarget(targetId)).id).toBe(targetId);
    });

    test("DELETE with the wrong name is 400 CONFIRMATION_MISMATCH", async () => {
      await expectError(
        await call(`${siteId(NAME)}?confirm=upd-web`, { method: "DELETE" }),
        400,
        "CONFIRMATION_MISMATCH",
      );
      expect((await readTarget(targetId)).id).toBe(targetId);
    });

    test("DELETE with the name answers 202 and the operation succeeds", async () => {
      expect(generated.length).toBeGreaterThan(0);
      const response = await call(`${siteId(NAME)}?confirm=${NAME}`, {
        method: "DELETE",
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("202 ");
      const accepted = acceptedWriteSchema.parse(JSON.parse(text));
      await drain();
      const op = await operationStatus(accepted.operation.id);
      expect(`${op.status} ${JSON.stringify(op.error)}`).toBe("Succeeded null");
    });

    test("the deploy target is gone", async () => {
      expect((await forge(`/targets/${targetId}`)).status).toBe(404);
      expect(await targetNamed("web-del", NAME)).toBeUndefined();
      const rows = await db
        .select({ id: deployDomains.id })
        .from(deployDomains)
        .where(eq(deployDomains.targetId, targetId));
      expect(rows).toHaveLength(0);
    });

    test("the site and its child rows are removed outright, not soft-deleted", async () => {
      await expectError(await call(siteId(NAME)), 404);
      await expectError(await call(domainId(NAME, generated)), 404);
      expect(await registryRowsNamed(SITE, NAME)).toHaveLength(0);
      expect(await registryRowsNamed(DOMAIN, generated)).toHaveLength(0);
    });

    test("recover and purge answer 404", async () => {
      await expectError(
        await call(`${siteId(NAME)}/recover`, { method: "POST" }),
        404,
      );
      await expectError(
        await call(`${siteId(NAME)}/purge?confirm=${NAME}`, { method: "POST" }),
        404,
      );
      expect(pending).toHaveLength(0);
    });
  });

  describe("domains", () => {
    const SITE_NAME = "dom-web";
    const SHOP = `shop-dom.${ZONE}`;
    const BLOG = `blog-dom.${ZONE}`;
    let targetId = "";

    async function createDomain(hostname: string): Promise<void> {
      const response = await call(domainId(SITE_NAME, hostname), {
        method: "PUT",
        body: { properties: { hostname } },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("202 ");
      const accepted = acceptedWriteSchema.parse(JSON.parse(text));
      await drain();
      const op = await operationStatus(accepted.operation.id);
      expect(`${op.status} ${JSON.stringify(op.error)}`).toBe("Succeeded null");
    }

    async function forgeDomain(hostname: string): Promise<DeployDomain> {
      const domain = (await domainsOf(targetId)).find(
        (row) => row.hostname === hostname,
      );
      if (domain === undefined) throw new Error(`no domain ${hostname}`);
      return domain;
    }

    beforeAll(async () => {
      await createSite(SITE_NAME, {
        projectSlug: "web-dom",
        repository: { owner: "denizlg24", name: "dom" },
      });
      targetId = (await requireTarget("web-dom", SITE_NAME)).id;
    });

    test("PUT answers 202 and the settled domain exists on the target and in the registry", async () => {
      await createDomain(SHOP);
      const domain = await forgeDomain(SHOP);
      expect(domain.origin).toBe("manual");
      expect(domain.retiredAt).toBeNull();
      const child = await readDomain(SITE_NAME, SHOP);
      expect(child.provisioningState).toBe("Succeeded");
      expect(child.properties.hostname).toBe(SHOP);
      expect(child.properties.origin).toBe("manual");
      expect(child.properties.mode).toBe(domain.mode);
      expect(child.properties.isPrimary).toBe(domain.isPrimary);
      expect(child.properties.redirectTo).toBeNull();
    });

    test("a hostname property that differs from the name is a 400", async () => {
      await expectError(
        await call(domainId(SITE_NAME, `mismatch-dom.${ZONE}`), {
          method: "PUT",
          body: { properties: { hostname: `other-dom.${ZONE}` } },
        }),
        400,
      );
      expect(pending).toHaveLength(0);
    });

    test("an origin on create is 400 READ_ONLY_PROPERTY", async () => {
      const hostname = `origin-dom.${ZONE}`;
      await expectError(
        await call(domainId(SITE_NAME, hostname), {
          method: "PUT",
          body: { properties: { hostname, origin: "generated" } },
        }),
        400,
        "READ_ONLY_PROPERTY",
      );
      expect(pending).toHaveLength(0);
    });

    test("a status on create is 400 READ_ONLY_PROPERTY", async () => {
      const hostname = `status-dom.${ZONE}`;
      await expectError(
        await call(domainId(SITE_NAME, hostname), {
          method: "PUT",
          body: { properties: { hostname, status: "active" } },
        }),
        400,
        "READ_ONLY_PROPERTY",
      );
      expect(pending).toHaveLength(0);
    });

    test("a redirectTo on create is a 400", async () => {
      const hostname = `redirect-dom.${ZONE}`;
      await expectError(
        await call(domainId(SITE_NAME, hostname), {
          method: "PUT",
          body: { properties: { hostname, redirectTo: SHOP } },
        }),
        400,
      );
      expect(pending).toHaveLength(0);
      expect(
        (await domainsOf(targetId)).map((row) => row.hostname),
      ).not.toContain(hostname);
    });

    test("an unknown property is 400 UNKNOWN_PROPERTY", async () => {
      const hostname = `unknown-dom.${ZONE}`;
      await expectError(
        await call(domainId(SITE_NAME, hostname), {
          method: "PUT",
          body: { properties: { hostname, sslValidationMethod: "http" } },
        }),
        400,
        "UNKNOWN_PROPERTY",
      );
    });

    test("a hostname another target already serves is 409 PHYSICAL_NAME_TAKEN", async () => {
      const alpha = await requireTarget("web-alpha", "alpha-web");
      const taken = (await domainsOf(alpha.id))[0]?.hostname ?? "";
      expect(taken.length).toBeGreaterThan(0);
      await expectError(
        await call(domainId(SITE_NAME, taken), {
          method: "PUT",
          body: { properties: { hostname: taken } },
        }),
        409,
        "PHYSICAL_NAME_TAKEN",
      );
      expect(pending).toHaveLength(0);
    });

    test("redirectTo makes the domain redirect to another domain of the site", async () => {
      await createDomain(BLOG);
      const response = await call(domainId(SITE_NAME, BLOG), {
        method: "PUT",
        body: { properties: { redirectTo: SHOP } },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("200 ");
      expect(pending).toHaveLength(0);
      expect((await forgeDomain(BLOG)).redirectsTo).toBe(SHOP);
      expect((await readDomain(SITE_NAME, BLOG)).properties.redirectTo).toBe(
        SHOP,
      );
    });

    test("a null redirectTo makes it serve again", async () => {
      const response = await call(domainId(SITE_NAME, BLOG), {
        method: "PUT",
        body: { properties: { redirectTo: null } },
      });
      expect(response.status).toBe(200);
      expect((await forgeDomain(BLOG)).redirectsTo).toBeNull();
      expect(
        (await readDomain(SITE_NAME, BLOG)).properties.redirectTo,
      ).toBeNull();
    });

    test("isPrimary:true makes it primary and the previous primary's row reports not-primary", async () => {
      const previous = (await domainsOf(targetId)).find(
        (row) => row.isPrimary && row.retiredAt === null,
      );
      if (previous === undefined) throw new Error("no live primary domain");
      expect(previous.hostname).not.toBe(BLOG);

      const response = await call(domainId(SITE_NAME, BLOG), {
        method: "PUT",
        body: { properties: { isPrimary: true } },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("200 ");
      expect((await forgeDomain(BLOG)).isPrimary).toBe(true);
      expect((await readDomain(SITE_NAME, BLOG)).properties.isPrimary).toBe(
        true,
      );
      expect(
        (await readDomain(SITE_NAME, previous.hostname)).properties.isPrimary,
      ).toBe(false);
    });

    test("redirectTo and isPrimary together is 400 INVALID_DOMAIN_UPDATE", async () => {
      await expectError(
        await call(domainId(SITE_NAME, SHOP), {
          method: "PUT",
          body: { properties: { redirectTo: BLOG, isPrimary: true } },
        }),
        400,
        "INVALID_DOMAIN_UPDATE",
      );
      expect((await forgeDomain(SHOP)).redirectsTo).toBeNull();
      expect((await forgeDomain(BLOG)).isPrimary).toBe(true);
    });

    test("isPrimary:false on the primary is 400 INVALID_DOMAIN_UPDATE", async () => {
      await expectError(
        await call(domainId(SITE_NAME, BLOG), {
          method: "PUT",
          body: { properties: { isPrimary: false } },
        }),
        400,
        "INVALID_DOMAIN_UPDATE",
      );
      expect((await forgeDomain(BLOG)).isPrimary).toBe(true);
    });

    test("changing mode is 400 IMMUTABLE_PROPERTY", async () => {
      const current = (await readDomain(SITE_NAME, SHOP)).properties.mode;
      await expectError(
        await call(domainId(SITE_NAME, SHOP), {
          method: "PUT",
          body: {
            properties: {
              mode:
                current === "zone_record" ? "custom_hostname" : "zone_record",
            },
          },
        }),
        400,
        "IMMUTABLE_PROPERTY",
      );
    });

    test("changing origin or status is 400 READ_ONLY_PROPERTY", async () => {
      await expectError(
        await call(domainId(SITE_NAME, SHOP), {
          method: "PUT",
          body: { properties: { origin: "generated" } },
        }),
        400,
        "READ_ONLY_PROPERTY",
      );
      await expectError(
        await call(domainId(SITE_NAME, SHOP), {
          method: "PUT",
          body: { properties: { status: "failed" } },
        }),
        400,
        "READ_ONLY_PROPERTY",
      );
    });

    test("DELETE needs no confirmation, answers 202 and removes the domain everywhere", async () => {
      const response = await call(domainId(SITE_NAME, SHOP), {
        method: "DELETE",
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("202 ");
      const accepted = acceptedWriteSchema.parse(JSON.parse(text));
      await drain();
      const op = await operationStatus(accepted.operation.id);
      expect(`${op.status} ${JSON.stringify(op.error)}`).toBe("Succeeded null");
      expect(
        (await domainsOf(targetId)).map((row) => row.hostname),
      ).not.toContain(SHOP);
      await expectError(await call(domainId(SITE_NAME, SHOP)), 404);
    });

    test("deleting the generated, non-retired domain is 409 DOMAIN_GENERATED", async () => {
      const target = await requireTarget("web-alpha", "alpha-web");
      const generated = (await domainsOf(target.id)).find(
        (row) => row.origin === "generated" && row.retiredAt === null,
      );
      if (generated === undefined) throw new Error("no generated domain");
      await expectError(
        await call(domainId("alpha-web", generated.hostname), {
          method: "DELETE",
        }),
        409,
        "DOMAIN_GENERATED",
      );
      expect(pending).toHaveLength(0);
      expect((await domainsOf(target.id)).map((row) => row.hostname)).toContain(
        generated.hostname,
      );
    });

    test("recover and purge answer 404", async () => {
      expect(
        (await call(`${domainId(SITE_NAME, BLOG)}/recover`, { method: "POST" }))
          .status,
      ).toBe(404);
      expect(
        (
          await call(`${domainId(SITE_NAME, BLOG)}/purge?confirm=${BLOG}`, {
            method: "POST",
          })
        ).status,
      ).toBe(404);
    });
  });

  describe("settings", () => {
    const LEGACY = "set-web";
    const PLATFORM = "plat-web";
    const DB_NAME = "set-db";
    const DB_ID = formatResourceId({
      group: GROUP,
      type: PG,
      names: [DB_NAME],
    });
    const VAULT = "web-kv";
    const SECRET_ID = `/resourceGroups/${GROUP}/providers/Deniz.KeyVault/vaults/${VAULT}/secrets/api-key`;
    let legacyTargetId = "";

    async function legacyEnv(): Promise<unknown> {
      const response = await forge(`/targets/${legacyTargetId}/env`);
      expect(response.status).toBe(200);
      return await response.json();
    }

    async function settingEdgesInto(id: string) {
      return (await references(id, "inbound")).filter(
        (edge) => edge.kind === "setting",
      );
    }

    beforeAll(async () => {
      await createSite(LEGACY, {
        projectSlug: "web-set",
        repository: { owner: "denizlg24", name: "set" },
      });
      await createSite(PLATFORM, {
        projectSlug: "web-plat",
        repository: { owner: "denizlg24", name: "plat" },
      });
      legacyTargetId = (await requireTarget("web-set", LEGACY)).id;
      const platformTarget = await requireTarget("web-plat", PLATFORM);
      await db
        .update(deployTargets)
        .set({ settingsSource: "platform" })
        .where(eq(deployTargets.id, platformTarget.id));

      const env = await forge(`/targets/${legacyTargetId}/env`, {
        method: "PUT",
        body: {
          vars: [{ key: "LEGACY_KEY", source: "literal", value: "legacy" }],
        },
      });
      expect(env.status).toBe(200);

      const database = await call(DB_ID, { method: "PUT", body: {} });
      expect(database.status).toBe(202);
      await drain();

      const vault = await call(
        `/resourceGroups/${GROUP}/providers/Deniz.KeyVault/vaults/${VAULT}`,
        { method: "PUT", body: {} },
      );
      expect(vault.status).toBe(201);
      const secret = await call(
        `/resourceGroups/${GROUP}/providers/Deniz.KeyVault/vaults/${VAULT}/secrets/api-key`,
        { method: "PUT", body: { value: "settings-canary" } },
      );
      expect(secret.status).toBe(201);
    });

    test("PUT default on a legacy site finishes inline and stores the values", async () => {
      const envBefore = await legacyEnv();
      const values: Record<string, SettingValue> = {
        GREETING: { kind: "plain", value: "hello" },
        DATABASE_URL: {
          kind: "resource",
          resource: DB_NAME,
          property: "connectionString",
        },
      };
      const response = await call(settingsId(LEGACY), {
        method: "PUT",
        body: { properties: { values } },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("201 ");
      expect(pending).toHaveLength(0);

      const read = await call(settingsId(LEGACY));
      expect(read.status).toBe(200);
      expect(settingsSchema.parse(await read.json()).properties.values).toEqual(
        values,
      );
      expect(await legacyEnv()).toEqual(envBefore);
    });

    test("the settings document's references show as setting edges", async () => {
      const edges = await settingEdgesInto(DB_ID);
      expect(edges).toHaveLength(1);
      expect(edges[0]?.to).toBe(DB_ID);
      expect(edges[0]?.from.startsWith(siteId(LEGACY))).toBe(true);
    });

    test("a @vault reference on a legacy site shows as a setting edge into the secret", async () => {
      const values: Record<string, SettingValue> = {
        API_KEY: { kind: "vault", vault: VAULT, secret: "api-key" },
      };
      const response = await call(settingsId(LEGACY), {
        method: "PUT",
        body: { properties: { values } },
      });
      expect(response.status).toBe(200);
      const edges = (await references(siteId(LEGACY), "outbound")).filter(
        (edge) => edge.kind === "setting" && edge.to === SECRET_ID,
      );
      expect(edges).toHaveLength(1);
      expect(await settingEdgesInto(DB_ID)).toHaveLength(0);
    });

    test("a second PUT replaces the values and rebuilds the edges", async () => {
      const values: Record<string, SettingValue> = {
        GREETING: { kind: "plain", value: "bye" },
      };
      const response = await call(settingsId(LEGACY), {
        method: "PUT",
        body: { properties: { values } },
      });
      expect(response.status).toBe(200);
      const read = await call(settingsId(LEGACY));
      expect(settingsSchema.parse(await read.json()).properties.values).toEqual(
        values,
      );
      expect(
        (await references(siteId(LEGACY), "outbound")).filter(
          (edge) => edge.kind === "setting" && edge.to === SECRET_ID,
        ),
      ).toHaveLength(0);
      expect(await settingEdgesInto(DB_ID)).toHaveLength(0);
    });

    test("the legacy env vars are untouched by settings writes", async () => {
      const env = JSON.stringify(await legacyEnv());
      expect(env).toContain("LEGACY_KEY");
      expect(env).not.toContain("GREETING");
      expect(env).not.toContain("DATABASE_URL");
    });

    test("a settings name that is neither a slot nor an environment is 400 WRITE_NOT_SUPPORTED", async () => {
      await expectError(
        await call(settingsId(LEGACY, "staging"), {
          method: "PUT",
          body: { properties: { values: {} } },
        }),
        400,
        "WRITE_NOT_SUPPORTED",
      );
    });

    test("an unknown property is 400 UNKNOWN_PROPERTY", async () => {
      await expectError(
        await call(settingsId(LEGACY), {
          method: "PUT",
          body: { properties: { values: {}, scope: "all" } },
        }),
        400,
        "UNKNOWN_PROPERTY",
      );
    });

    test("a malformed value is 400 INVALID_PROPERTIES", async () => {
      await expectError(
        await call(settingsId(LEGACY), {
          method: "PUT",
          body: { properties: { values: { BAD: { kind: "magic" } } } },
        }),
        400,
        "INVALID_PROPERTIES",
      );
    });

    async function putPlatform(
      values: Record<string, SettingValue>,
    ): Promise<Response> {
      return await call(settingsId(PLATFORM), {
        method: "PUT",
        body: { properties: { values } },
      });
    }

    test("a platform-mode site refuses a resource value naming no database with 400 SETTING_UNRESOLVABLE", async () => {
      await expectError(
        await putPlatform({
          DATABASE_URL: {
            kind: "resource",
            resource: "no-such-db",
            property: "connectionString",
          },
        }),
        400,
        "SETTING_UNRESOLVABLE",
      );
      await expectError(await call(settingsId(PLATFORM)), 404);
    });

    test("a platform-mode site refuses a template naming no database with 400 SETTING_UNRESOLVABLE", async () => {
      await expectError(
        await putPlatform({
          DATABASE_HOST: {
            kind: "template",
            template: `\${@resource(${DB_NAME}).host}/\${@resource(no-such-db).host}`,
          },
        }),
        400,
        "SETTING_UNRESOLVABLE",
      );
      await expectError(await call(settingsId(PLATFORM)), 404);
    });

    test("a platform-mode site stores resource and template values naming a database of its group", async () => {
      const values: Record<string, SettingValue> = {
        DATABASE_URL: {
          kind: "resource",
          resource: DB_NAME,
          property: "connectionString",
        },
        DATABASE_HOST: {
          kind: "template",
          template: `\${@resource(${DB_NAME}).host}`,
        },
      };
      const response = await putPlatform(values);
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("201 ");
      const read = await call(settingsId(PLATFORM));
      expect(settingsSchema.parse(await read.json()).properties.values).toEqual(
        values,
      );
    });

    test("a platform-mode site refuses a @vault reference to a missing secret with 400 VAULT_SECRET_NOT_FOUND", async () => {
      await expectError(
        await call(settingsId(PLATFORM), {
          method: "PUT",
          body: {
            properties: {
              values: {
                API_KEY: { kind: "vault", vault: VAULT, secret: "missing" },
              },
            },
          },
        }),
        400,
        "VAULT_SECRET_NOT_FOUND",
      );
    });

    test("a platform-mode site accepts plain values and a @vault reference to an existing secret", async () => {
      const values: Record<string, SettingValue> = {
        MODE: { kind: "plain", value: "platform" },
        API_KEY: { kind: "vault", vault: VAULT, secret: "api-key" },
      };
      const response = await call(settingsId(PLATFORM), {
        method: "PUT",
        body: { properties: { values } },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("200 ");
      const read = await call(settingsId(PLATFORM));
      expect(settingsSchema.parse(await read.json()).properties.values).toEqual(
        values,
      );
    });

    test("deleting a platform-mode site's settings is 409 SETTINGS_IN_USE", async () => {
      await expectError(
        await call(settingsId(PLATFORM), { method: "DELETE" }),
        409,
        "SETTINGS_IN_USE",
      );
      expect((await call(settingsId(PLATFORM))).status).toBe(200);
    });

    test("deleting a legacy site's settings needs no confirmation, clears its edges and removes it", async () => {
      const put = await call(settingsId(LEGACY), {
        method: "PUT",
        body: {
          properties: {
            values: {
              DATABASE_URL: {
                kind: "resource",
                resource: DB_NAME,
                property: "connectionString",
              },
            },
          },
        },
      });
      expect(put.status).toBe(200);
      const envBefore = await legacyEnv();

      const response = await call(settingsId(LEGACY), { method: "DELETE" });
      expect(response.status).toBe(204);
      expect(pending).toHaveLength(0);
      await expectError(await call(settingsId(LEGACY)), 404);
      expect(await settingEdgesInto(DB_ID)).toHaveLength(0);
      expect(await registryRowsNamed(SETTINGS, "default")).toHaveLength(1);
      expect(await legacyEnv()).toEqual(envBefore);
    });

    test("recover and purge on settings answer 404", async () => {
      expect(
        (await call(`${settingsId(LEGACY)}/recover`, { method: "POST" }))
          .status,
      ).toBe(404);
      expect(
        (
          await call(`${settingsId(LEGACY)}/purge?confirm=default`, {
            method: "POST",
          })
        ).status,
      ).toBe(404);
    });
  });

  describe("read-only site children", () => {
    const NAME = "ro-web";

    /**
     * Slots and deployments are not mirrored yet, so a row is planted under the
     * site to exercise PATCH and DELETE against something that exists.
     */
    beforeAll(async () => {
      await createSite(NAME, {
        projectSlug: "web-ro",
        repository: { owner: "denizlg24", name: "ro" },
      });
      const [site] = await db
        .select({ id: rmResources.id, groupId: rmResources.groupId })
        .from(rmResources)
        .where(and(eq(rmResources.type, SITE), eq(rmResources.name, NAME)));
      if (site === undefined) throw new Error("no site row");
      await db.insert(rmResources).values([
        {
          groupId: site.groupId,
          parentId: site.id,
          type: SLOT,
          name: "staging",
          properties: { kind: "environment", gitRef: "staging" },
          createdBy: "backfill",
          lastModifiedBy: "backfill",
        },
        {
          groupId: site.groupId,
          parentId: site.id,
          type: DEPLOYMENT,
          name: "first",
          properties: {
            kind: "production",
            status: "ready",
            gitRef: "main",
            gitSha: "a".repeat(40),
            hostname: `ro-first.${ZONE}`,
          },
          createdBy: "backfill",
          lastModifiedBy: "backfill",
        },
      ]);
    });

    const cases: [string, ResourceType, string][] = [
      ["slots", SLOT, "staging"],
      ["deployments", DEPLOYMENT, "first"],
    ];
    for (const [label, type, child] of cases) {
      const id = formatResourceId({ group: GROUP, type, names: [NAME, child] });
      const missing = formatResourceId({
        group: GROUP,
        type,
        names: [NAME, "never-written"],
      });

      test(`PUT of a new ${label} child is 400 WRITE_NOT_SUPPORTED`, async () => {
        await expectError(
          await call(missing, { method: "PUT", body: { properties: {} } }),
          400,
          "WRITE_NOT_SUPPORTED",
        );
        expect(pending).toHaveLength(0);
      });

      test(`PUT on an existing ${label} child is 400 WRITE_NOT_SUPPORTED`, async () => {
        await expectError(
          await call(id, { method: "PUT", body: { tags: { a: "b" } } }),
          400,
          "WRITE_NOT_SUPPORTED",
        );
      });

      test(`PATCH on an existing ${label} child is 400 WRITE_NOT_SUPPORTED`, async () => {
        const current = await call(id);
        expect(current.status).toBe(200);
        const etag = current.headers.get("etag") ?? 'W/"1"';
        await expectError(
          await call(id, {
            method: "PATCH",
            body: { tags: { a: "b" } },
            headers: { "if-match": etag },
          }),
          400,
          "WRITE_NOT_SUPPORTED",
        );
      });

      test(`DELETE on an existing ${label} child is 400 WRITE_NOT_SUPPORTED`, async () => {
        await expectError(
          await call(`${id}?confirm=${child}`, { method: "DELETE" }),
          400,
          "WRITE_NOT_SUPPORTED",
        );
        expect((await call(id)).status).toBe(200);
      });
    }
  });

  describe("domain registry sync", () => {
    const SITE_NAME = "sync-web";
    const EXTRA = `extra-sync.${ZONE}`;
    let targetId = "";
    let generatedHostname = "";

    async function domainRowCount(): Promise<number> {
      const rows = await db
        .select({ id: rmResources.id })
        .from(rmResources)
        .where(eq(rmResources.type, DOMAIN));
      return rows.length;
    }

    beforeAll(async () => {
      await createSite(SITE_NAME, {
        projectSlug: "web-sync",
        repository: { owner: "denizlg24", name: "sync" },
      });
      targetId = (await requireTarget("web-sync", SITE_NAME)).id;
      const generated = (await domainsOf(targetId)).find(
        (row) => row.origin === "generated",
      );
      if (generated === undefined) throw new Error("no generated domain");
      generatedHostname = generated.hostname;
    });

    test("a domain row written outside a platform write appears as a site child after a sync", async () => {
      await db.insert(deployDomains).values({
        targetId,
        hostname: EXTRA,
        mode: "zone_record",
        origin: "manual",
        status: "active",
      });

      await syncDomainRowsForTarget(db, targetId, "system");

      const child = await readDomain(SITE_NAME, EXTRA);
      expect(child.properties.hostname).toBe(EXTRA);
      expect(child.properties.origin).toBe("manual");
      expect(child.properties.mode).toBe("zone_record");
      expect(child.properties.isPrimary).toBe(false);
      expect(child.properties.redirectTo).toBeNull();
    });

    test("a changed row updates its site child after a sync", async () => {
      await db
        .update(deployDomains)
        .set({ redirectTo: generatedHostname })
        .where(eq(deployDomains.hostname, EXTRA));

      await syncDomainRowsForTarget(db, targetId, "system");

      expect((await readDomain(SITE_NAME, EXTRA)).properties.redirectTo).toBe(
        generatedHostname,
      );
    });

    test("a removed row removes its site child after a sync", async () => {
      await db.delete(deployDomains).where(eq(deployDomains.hostname, EXTRA));

      await syncDomainRowsForTarget(db, targetId, "system");

      await expectError(await call(domainId(SITE_NAME, EXTRA)), 404);
    });

    test("a sync for a target with no registered site writes nothing to the registry", async () => {
      const [bare] = await db
        .insert(deployTargets)
        .values({
          projectId: projectId("web-sync"),
          name: "sync-bare",
          repoOwner: "denizlg24",
          repoName: "bare",
        })
        .returning({ id: deployTargets.id });
      if (bare === undefined) throw new Error("no bare target");
      await db.insert(deployDomains).values({
        targetId: bare.id,
        hostname: `bare-sync.${ZONE}`,
        mode: "zone_record",
        origin: "manual",
        status: "active",
      });
      const before = await domainRowCount();

      await syncDomainRowsForTarget(db, bare.id, "system");

      expect(await domainRowCount()).toBe(before);
    });

    test("a domain added and removed through Forge's domain routes is mirrored in the registry", async () => {
      const hostname = `forge-sync.${ZONE}`;
      const created = await forge(`/targets/${targetId}/domains`, {
        method: "POST",
        body: { hostname },
      });
      const text = await created.text();
      expect(`${created.status} ${text}`).toMatch(/^20\d /);
      expect((await readDomain(SITE_NAME, hostname)).properties.hostname).toBe(
        hostname,
      );

      const row = (await domainsOf(targetId)).find(
        (domain) => domain.hostname === hostname,
      );
      if (row === undefined) throw new Error("no forge-sync row");
      const deleted = await forge(`/domains/${row.id}`, { method: "DELETE" });
      expect(deleted.status).toBeLessThan(300);
      await expectError(await call(domainId(SITE_NAME, hostname)), 404);
    });

    test("a platform write making the generated domain primary is refused with DOMAIN_GENERATED_PRIMARY while an active manual domain exists", async () => {
      const site = "refuse-web";
      await createSite(site, {
        projectSlug: "web-sync",
        repository: { owner: "denizlg24", name: "refuse" },
      });
      const refuseTargetId = (await requireTarget("web-sync", site)).id;
      const generated = (await domainsOf(refuseTargetId)).find(
        (row) => row.origin === "generated",
      );
      if (generated === undefined) throw new Error("no generated domain");
      const manual = "shop-refuse.example.org";
      await db
        .update(deployDomains)
        .set({ isPrimary: false })
        .where(eq(deployDomains.targetId, refuseTargetId));
      await db.insert(deployDomains).values({
        targetId: refuseTargetId,
        hostname: manual,
        mode: "custom_hostname",
        origin: "manual",
        isPrimary: true,
        status: "active",
        sslValidationMethod: "http",
      });
      await syncDomainRowsForTarget(db, refuseTargetId, "system");
      expect(
        (await readDomain(site, generated.hostname)).properties.isPrimary,
      ).toBe(false);

      await expectError(
        await call(domainId(site, generated.hostname), {
          method: "PUT",
          body: { properties: { isPrimary: true } },
        }),
        400,
        "DOMAIN_GENERATED_PRIMARY",
      );
      expect(pending).toHaveLength(0);
      const rows = await domainsOf(refuseTargetId);
      expect(
        rows.filter((row) => row.isPrimary).map((row) => row.hostname),
      ).toEqual([manual]);
    });
  });

  describe("deployment url", () => {
    const SITE_NAME = "url-web";
    const detailSchema = z.object({ data: forgeDeploymentDetailSchema });
    let targetId = "";
    let primaryHostname = "";

    async function insertDeployment(values: {
      targetId: string;
      kind: "production" | "environment" | "preview";
      dnsRecordId: string | null;
      environmentId?: string;
    }): Promise<{ id: string; hostname: string }> {
      const hostname = `url-${crypto.randomUUID().slice(0, 8)}.${ZONE}`;
      const [row] = await db
        .insert(deployments)
        .values({
          targetId: values.targetId,
          kind: values.kind,
          environmentId: values.environmentId ?? null,
          status: "ready",
          gitRef: "main",
          gitSha: "b".repeat(40),
          hostname,
          dnsRecordId: values.dnsRecordId,
          memoryReservationMb: 256,
          memoryCeilingMb: 512,
          triggeredBy: "git",
          prNumber: values.kind === "preview" ? 7 : null,
          readyAt: new Date(),
        })
        .returning({ id: deployments.id });
      if (row === undefined) throw new Error("no deployment");
      return { id: row.id, hostname };
    }

    async function urlOf(deploymentId: string): Promise<string> {
      const response = await app.request(
        `${API}/api/forge/deployments/${deploymentId}`,
        { headers: { cookie: superCookie } },
      );
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("200 ");
      return detailSchema.parse(JSON.parse(text)).data.url;
    }

    beforeAll(async () => {
      await createSite(SITE_NAME, {
        projectSlug: "web-url",
        repository: { owner: "denizlg24", name: "url" },
      });
      const target = await requireTarget("web-url", SITE_NAME);
      targetId = target.id;
      if (target.primaryHostname === null)
        throw new Error("url-web has no primary hostname");
      primaryHostname = target.primaryHostname;
    });

    test("a production deployment without its own record answers on the target's primary", async () => {
      const deployment = await insertDeployment({
        targetId,
        kind: "production",
        dnsRecordId: null,
      });
      expect(await urlOf(deployment.id)).toBe(`https://${primaryHostname}`);
    });

    test("a production deployment with its own record answers on its own hostname", async () => {
      const deployment = await insertDeployment({
        targetId,
        kind: "production",
        dnsRecordId: "url-record-1",
      });
      expect(await urlOf(deployment.id)).toBe(`https://${deployment.hostname}`);
    });

    test("an environment deployment without its own record answers on the environment hostname", async () => {
      const environmentHostname = `url-staging.${ZONE}`;
      const [environment] = await db
        .insert(deployEnvironments)
        .values({ targetId, name: "staging", hostname: environmentHostname })
        .returning({ id: deployEnvironments.id });
      if (environment === undefined) throw new Error("no environment");
      const deployment = await insertDeployment({
        targetId,
        kind: "environment",
        dnsRecordId: null,
        environmentId: environment.id,
      });
      expect(await urlOf(deployment.id)).toBe(`https://${environmentHostname}`);
    });

    test("a preview without its own record answers on its own hostname, not the primary", async () => {
      const deployment = await insertDeployment({
        targetId,
        kind: "preview",
        dnsRecordId: null,
      });
      expect(await urlOf(deployment.id)).toBe(`https://${deployment.hostname}`);
    });

    test("a production deployment of a target with no primary answers on its own hostname", async () => {
      const [bare] = await db
        .insert(deployTargets)
        .values({
          projectId: projectId("web-url"),
          name: "url-bare",
          repoOwner: "denizlg24",
          repoName: "bare",
        })
        .returning({ id: deployTargets.id });
      if (bare === undefined) throw new Error("no bare target");
      const deployment = await insertDeployment({
        targetId: bare.id,
        kind: "production",
        dnsRecordId: null,
      });
      expect(await urlOf(deployment.id)).toBe(`https://${deployment.hostname}`);
    });
  });

  describe("POST /api/deploy/targets with domains", () => {
    const base = {
      projectId: "",
      repoOwner: "denizlg24",
      repoName: "tdom",
    };

    beforeAll(() => {
      base.projectId = projectId("web-tdom");
    });

    async function targetCount(): Promise<number> {
      return (await db.select({ id: deployTargets.id }).from(deployTargets))
        .length;
    }

    async function domainCount(): Promise<number> {
      return (await db.select({ id: deployDomains.id }).from(deployDomains))
        .length;
    }

    test("attaches the listed domains after the generated name, with the requested one primary", async () => {
      const www = `www-tdom.${ZONE}`;
      const docs = `docs-tdom.${ZONE}`;
      const target = await postTarget({
        ...base,
        name: "tdom-app",
        domains: [{ hostname: www }, { hostname: docs, isPrimary: true }],
      });

      const rows = await domainsOf(target.id);
      expect(rows.map((row) => row.hostname).sort()).toEqual(
        [`web-tdom-tdom-app.${ZONE}`, docs, www].sort(),
      );
      expect(
        rows.filter((row) => row.isPrimary).map((row) => row.hostname),
      ).toEqual([docs]);
    });

    test("accepts ten domains", async () => {
      const domains = Array.from({ length: 10 }, (_, index) => ({
        hostname: `ten-${index}-tdom.${ZONE}`,
      }));
      const target = await postTarget({ ...base, name: "tdom-ten", domains });

      const hostnames = (await domainsOf(target.id)).map((row) => row.hostname);
      for (const domain of domains)
        expect(hostnames).toContain(domain.hostname);
    });

    test("refuses eleven domains with a 400 and creates nothing", async () => {
      const targets = await targetCount();
      const response = await forge("/targets", {
        method: "POST",
        body: {
          ...base,
          name: "tdom-eleven",
          domains: Array.from({ length: 11 }, (_, index) => ({
            hostname: `eleven-${index}-tdom.${ZONE}`,
          })),
        },
      });
      expect(response.status).toBe(400);
      expect(await targetCount()).toBe(targets);
    });

    test("refuses two primary domains with a 400 and creates nothing", async () => {
      const targets = await targetCount();
      const domains = await domainCount();
      const response = await forge("/targets", {
        method: "POST",
        body: {
          ...base,
          name: "tdom-two-primaries",
          domains: [
            { hostname: `one-tdom.${ZONE}`, isPrimary: true },
            { hostname: `two-tdom.${ZONE}`, isPrimary: true },
          ],
        },
      });
      expect(response.status).toBe(400);
      expect(await targetCount()).toBe(targets);
      expect(await domainCount()).toBe(domains);
    });

    test("a hostname already in use rejects the whole create with DOMAIN_TAKEN and writes nothing", async () => {
      const alpha = await requireTarget("web-alpha", "alpha-web");
      const taken = (await domainsOf(alpha.id))[0]?.hostname ?? "";
      expect(taken.length).toBeGreaterThan(0);
      const fresh = `fresh-tdom.${ZONE}`;
      const targets = await targetCount();
      const domains = await domainCount();

      const response = await forge("/targets", {
        method: "POST",
        body: {
          ...base,
          name: "tdom-taken",
          domains: [{ hostname: fresh }, { hostname: taken }],
        },
      });
      const text = await response.text();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(apiErrorResponseSchema.parse(JSON.parse(text)).error.code).toBe(
        "DOMAIN_TAKEN",
      );
      expect(await targetCount()).toBe(targets);
      expect(await domainCount()).toBe(domains);
      expect(await targetNamed("web-tdom", "tdom-taken")).toBeUndefined();
      const freshRows = await db
        .select({ id: deployDomains.id })
        .from(deployDomains)
        .where(eq(deployDomains.hostname, fresh));
      expect(freshRows).toHaveLength(0);
    });
  });
});
