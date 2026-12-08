import {
  afterAll,
  afterEach,
  beforeAll,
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
  createProvisionerRegistry,
  type PeekableRateLimitStore,
  type Provisioner,
  type RateLimitDecision,
  type SearchKeyClient,
} from "@repo/cloud-core";
import {
  deployDomains,
  deployGithubInstallations,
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
  createDataProvider,
  createProviderRegistry,
  createRootKeyRing,
  createWebProvider,
  type Scheduler,
} from "@repo/cloud-core/platform";
import type { DbType } from "@repo/schemas/cloud";
import {
  acceptedWriteSchema,
  deploySiteResponseSchema,
  formatResourceId,
  operationSchema,
  platformErrorResponseSchema,
  type ResourceType,
  type SettingValue,
  settingsSchema,
  siteSchema,
} from "@repo/schemas/platform";
import { and, asc, eq, isNull, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { GithubSurfaces } from "../deploy/github-surfaces";
import { ForgeOps } from "../deploy/ops";
import { DeployAgentProxy } from "../deploy/proxy";
import { deployRoutes } from "../deploy/routes";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { FakeGithub, type FakeRepo } from "./fake-github.test-support";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy, vault and GitHub installation tables
 * are truncated.
 *
 * Wired as a host with a deploy agent and a GitHub App: site operations come
 * from the real deploy routes, whose GitHub client is a real
 * `GithubAppClient` over an in-memory GitHub (`FakeGithub`). The faked
 * boundaries are GitHub, the deploy agent (a fetch stub behind the real
 * proxy), Cloudflare (absent), the storage root and the data engines. The
 * stored GitHub installation is a planted row, as a webhook or sync would
 * leave it. The scheduler is manual so an accepted operation runs only when a
 * test drains it.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const ZONE = "denizlg24.com";
const GROUP = "deploys";
const PROJECT = "deploys-proj";
const VAULT = "deploys-kv";
const INSTALLATION = 11;

const SITE: ResourceType = "Deniz.Web/sites";
const SETTINGS: ResourceType = "Deniz.Web/sites/settings";
const DOMAIN: ResourceType = "Deniz.Web/sites/domains";
const PG: ResourceType = "Deniz.Data/postgresDatabases";

const SHA_MAIN = "a".repeat(40);
const SHA_FEATURE = "b".repeat(40);

function siteId(name: string): string {
  return formatResourceId({ group: GROUP, type: SITE, names: [name] });
}
function settingsId(site: string): string {
  return formatResourceId({
    group: GROUP,
    type: SETTINGS,
    names: [site, "default"],
  });
}

const VITE_TREE = {
  "": ["package.json", "bun.lock"],
  "package.json": JSON.stringify({
    scripts: { build: "vite build" },
    dependencies: { vite: "5.0.0" },
  }),
  "bun.lock": "{}",
};

const REPO_NAMES = [
  "set-one",
  "set-empty",
  "plain-create",
  "on-update",
  "refused",
  "deploy-a",
  "paused",
] as const;

function repo(name: string): FakeRepo {
  return {
    owner: "denizlg24",
    name,
    pushedAt: "2026-12-01T00:00:00Z",
    branches: { main: SHA_MAIN, "feature/y": SHA_FEATURE },
    trees: { main: VITE_TREE, "feature/y": VITE_TREE },
  };
}

type ProvisionTarget = Parameters<Provisioner["provision"]>[0];
type DeprovisionTarget = Parameters<Provisioner["deprovision"]>[0];

class FakeProvisioner implements Provisioner {
  constructor(readonly type: DbType) {}

  async provision(_target: ProvisionTarget): Promise<void> {}

  async deprovision(_target: DeprovisionTarget): Promise<void> {}
}

class FakeSearch implements SearchKeyClient {
  async createKey(): Promise<{ key: string; uid: string }> {
    const uid = crypto.randomUUID();
    return { key: `key-${uid}`, uid };
  }

  async deleteKey(): Promise<unknown> {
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

/** The deploy agent: answers every call with an empty success. */
function fakeAgentFetch(): typeof fetch {
  const handler = async (): Promise<Response> => Response.json({});
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

interface Call {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

describeDb(
  "site create with settings and deploy-now through /platform/v1",
  () => {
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

    const github = new FakeGithub([
      {
        id: INSTALLATION,
        login: "denizlg24",
        type: "User",
        selection: "all",
        suspendedAt: null,
        repos: REPO_NAMES.map(repo),
      },
    ]);
    const surfaces = new GithubSurfaces({
      db,
      client: github.client,
      forgeBaseUrl: "https://forge.denizlg24.test",
    });

    const agent = new DeployAgentProxy({
      baseUrl: "http://forge-agent.test:4010",
      token: "a".repeat(48),
      fetchImplementation: fakeAgentFetch(),
    });
    const forgeOps = new ForgeOps({
      db,
      agent,
      dns: null,
      customHostnames: null,
      zoneName: ZONE,
      github: surfaces,
    });
    const provisioners = createProvisionerRegistry([
      new FakeProvisioner("postgres"),
      new FakeProvisioner("mongodb"),
      new FakeProvisioner("redis"),
    ]);
    const search = new FakeSearch();

    let ownerId = "";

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
      github: { client: github.client, surfaces },
      githubAppSlug: "forge-fake",
      envoyEnv: null,
      agentToken: "b".repeat(48),
      envEncryptionKey: "site-deploy-test-env-encryption-key-32-bytes!",
      kms,
      databaseEncryptionSecret: "site-deploy-test-database-encryption-secret",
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
      s3CredentialEncryptionKey: "site-deploy-test-s3-credential-key-32-bytes",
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

    function appWith(sites: typeof deploy.siteOperations | null) {
      return createCloudApiApp({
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
              encryptionSecret: "site-deploy-test-database-encryption-secret",
              search,
            }),
          ]),
          schedule,
          sites,
        }),
        forge: forgeManagementRoutes({
          db,
          monitor: new ForgeMonitor({ db, deployAgent: null }),
          previewShareSecret: "site-deploy-preview-share-secret-32-bytes",
        }),
      });
    }

    const app = appWith(deploy.siteOperations);
    const agentlessApp = appWith(null);

    let superCookie = "";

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

    async function request(
      target: ReturnType<typeof appWith>,
      path: string,
      { method = "GET", body, headers = {} }: Call = {},
    ): Promise<Response> {
      const all: Record<string, string> = { cookie: superCookie, ...headers };
      if (body !== undefined) all["content-type"] = "application/json";
      return await target.request(`${BASE}${path}`, {
        method,
        headers: all,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    }

    async function call(path: string, options: Call = {}): Promise<Response> {
      return await request(app, path, options);
    }

    async function expectError(
      response: Response,
      status: number,
      code: string,
    ): Promise<void> {
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith(`${status} `);
      const body = platformErrorResponseSchema.parse(JSON.parse(text));
      expect(body.error.code).toBe(code);
      expect(body.error.message.length).toBeGreaterThan(0);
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
      settings?: { values: Record<string, SettingValue> },
    ): Promise<void> {
      const response = await call(siteId(name), {
        method: "PUT",
        body:
          settings === undefined ? { properties } : { properties, settings },
      });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("202 ");
      const accepted = acceptedWriteSchema.parse(JSON.parse(text));
      await drain();
      const op = await operationStatus(accepted.operation.id);
      expect(`${op.status} ${JSON.stringify(op.error)}`).toBe("Succeeded null");
    }

    function siteBody(repoName: string, owner = "denizlg24") {
      return { projectSlug: PROJECT, repository: { owner, name: repoName } };
    }

    async function targetRow(name: string) {
      const [row] = await db
        .select()
        .from(deployTargets)
        .where(eq(deployTargets.name, name));
      return row;
    }

    async function requireTarget(name: string) {
      const row = await targetRow(name);
      if (row === undefined) throw new Error(`no target ${name}`);
      return row;
    }

    async function deploymentsOf(targetId: string) {
      return await db
        .select()
        .from(deployments)
        .where(eq(deployments.targetId, targetId))
        .orderBy(asc(deployments.createdAt));
    }

    async function deploymentById(id: string) {
      const [row] = await db
        .select()
        .from(deployments)
        .where(eq(deployments.id, id));
      if (row === undefined) throw new Error(`no deployment ${id}`);
      return row;
    }

    async function settingsRow(site: string) {
      const [parent] = await db
        .select({ id: rmResources.id })
        .from(rmResources)
        .where(
          and(
            eq(rmResources.type, SITE),
            eq(rmResources.name, site),
            isNull(rmResources.deletedAt),
          ),
        );
      if (parent === undefined) return undefined;
      const [row] = await db
        .select()
        .from(rmResources)
        .where(
          and(
            eq(rmResources.type, SETTINGS),
            eq(rmResources.parentId, parent.id),
            isNull(rmResources.deletedAt),
          ),
        );
      return row;
    }

    async function expectNothingCreated(name: string): Promise<void> {
      expect(pending).toHaveLength(0);
      const read = await call(siteId(name));
      expect(read.status).toBe(404);
      expect(await targetRow(name)).toBeUndefined();
    }

    beforeAll(async () => {
      const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
      if (!name.endsWith("_test"))
        throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
      await db.execute(
        sql`TRUNCATE TABLE ${deployments}, ${deployDomains}, ${deployTargets}, ${deployGithubInstallations}, ${resourceConnections}, ${resources}, ${projects}, ${folders}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
      );
      const owner = await seedOwner("deploys-owner");
      superCookie = owner.cookie;
      ownerId = owner.id;
      await db
        .insert(projects)
        .values({ name: PROJECT, slug: PROJECT, ownerId });
      await db.insert(deployGithubInstallations).values({
        installationId: INSTALLATION,
        accountLogin: "denizlg24",
        accountType: "User",
        repositorySelection: "all",
        repositories: REPO_NAMES.map((repoName) => ({
          owner: "denizlg24",
          name: repoName,
        })),
      });

      const group = await call(`/resourceGroups/${GROUP}`, {
        method: "PUT",
        body: {},
      });
      expect([200, 201]).toContain(group.status);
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

    afterEach(() => {
      github.failures.clear();
    });

    afterAll(async () => {
      pending.length = 0;
      await db.$client.end({ timeout: 5 });
    });

    describe("create with settings", () => {
      const values: Record<string, SettingValue> = {
        GREETING: { kind: "plain", value: "hello" },
        API_KEY: { kind: "vault", vault: VAULT, secret: "api-key" },
      };

      beforeAll(async () => {
        await createSite("set-one", siteBody("set-one"), { values });
        await createSite("set-empty", siteBody("set-empty"), { values: {} });
        await createSite("plain-create", siteBody("plain-create"));
      });

      test("the site's settings resource holds the values sent with the create", async () => {
        const response = await call(settingsId("set-one"));
        expect(response.status).toBe(200);
        expect(
          settingsSchema.parse(await response.json()).properties.values,
        ).toEqual(values);
      });

      test("the backing target reads its settings from the platform", async () => {
        expect((await requireTarget("set-one")).settingsSource).toBe(
          "platform",
        );
      });

      test("the settings were stored before the first deployment was queued", async () => {
        const target = await requireTarget("set-one");
        const queued = await deploymentsOf(target.id);
        expect(queued.length).toBeGreaterThan(0);
        const first = queued[0];
        const stored = await settingsRow("set-one");
        if (first === undefined || stored === undefined)
          throw new Error("missing deployment or settings row");
        expect(stored.createdAt.getTime()).toBeLessThanOrEqual(
          first.createdAt.getTime(),
        );
      });

      test("empty values write no settings and leave the target on its legacy source", async () => {
        expect((await call(settingsId("set-empty"))).status).toBe(404);
        expect(await settingsRow("set-empty")).toBeUndefined();
        expect((await requireTarget("set-empty")).settingsSource).toBe(
          "legacy",
        );
      });

      test("a create without settings writes none and stays legacy", async () => {
        expect(await settingsRow("plain-create")).toBeUndefined();
        expect((await requireTarget("plain-create")).settingsSource).toBe(
          "legacy",
        );
      });

      test("a create that omits the installation takes it from the stored installations and queues a first deployment", async () => {
        const target = await requireTarget("plain-create");
        expect(target.githubInstallationId).toBe(INSTALLATION);
        const queued = await deploymentsOf(target.id);
        expect(queued).toHaveLength(1);
        expect(queued[0]?.kind).toBe("production");
        expect(queued[0]?.gitRef).toBe("main");
        expect(queued[0]?.gitSha).toBe(SHA_MAIN);
      });

      test("settings on a site that already exists is 400 SETTINGS_ON_UPDATE and changes nothing", async () => {
        await createSite("on-update", siteBody("on-update"));
        const before = siteSchema.parse(
          await (await call(siteId("on-update"))).json(),
        );
        await expectError(
          await call(siteId("on-update"), {
            method: "PUT",
            body: {
              properties: {},
              settings: { values: { GREETING: { kind: "plain", value: "x" } } },
            },
          }),
          400,
          "SETTINGS_ON_UPDATE",
        );
        expect(pending).toHaveLength(0);
        expect((await call(settingsId("on-update"))).status).toBe(404);
        const after = siteSchema.parse(
          await (await call(siteId("on-update"))).json(),
        );
        expect(after.etag).toBe(before.etag);
        expect((await requireTarget("on-update")).settingsSource).toBe(
          "legacy",
        );
      });

      test("settings on a PATCH is 400 SETTINGS_ON_UPDATE", async () => {
        const current = siteSchema.parse(
          await (await call(siteId("on-update"))).json(),
        );
        await expectError(
          await call(siteId("on-update"), {
            method: "PATCH",
            body: {
              settings: { values: { GREETING: { kind: "plain", value: "x" } } },
            },
            headers: { "if-match": current.etag },
          }),
          400,
          "SETTINGS_ON_UPDATE",
        );
        expect((await call(settingsId("on-update"))).status).toBe(404);
      });

      test("settings on a domain is 400 SETTINGS_NOT_SUPPORTED", async () => {
        const hostname = `extra-set.${ZONE}`;
        await expectError(
          await call(
            formatResourceId({
              group: GROUP,
              type: DOMAIN,
              names: ["on-update", hostname],
            }),
            {
              method: "PUT",
              body: {
                properties: { hostname },
                settings: { values: {} },
              },
            },
          ),
          400,
          "SETTINGS_NOT_SUPPORTED",
        );
        expect(pending).toHaveLength(0);
      });

      test("settings on a database is 400 SETTINGS_NOT_SUPPORTED and creates nothing", async () => {
        const id = formatResourceId({
          group: GROUP,
          type: PG,
          names: ["set-db"],
        });
        await expectError(
          await call(id, {
            method: "PUT",
            body: {
              settings: { values: { A: { kind: "plain", value: "b" } } },
            },
          }),
          400,
          "SETTINGS_NOT_SUPPORTED",
        );
        expect(pending).toHaveLength(0);
        expect((await call(id)).status).toBe(404);
      });

      test("a reference to a vault secret that does not exist is 400 VAULT_SECRET_NOT_FOUND and creates nothing", async () => {
        await expectError(
          await call(siteId("refused"), {
            method: "PUT",
            body: {
              properties: siteBody("refused"),
              settings: {
                values: {
                  API_KEY: { kind: "vault", vault: VAULT, secret: "missing" },
                },
              },
            },
          }),
          400,
          "VAULT_SECRET_NOT_FOUND",
        );
        await expectNothingCreated("refused");
      });

      const unresolvable: [string, SettingValue][] = [
        [
          "resource",
          {
            kind: "resource",
            resource: "some-db",
            property: "connectionString",
          },
        ],
        [
          "template",
          { kind: "template", template: "${@resource(some-db).host}" },
        ],
      ];
      for (const [kind, value] of unresolvable) {
        test(`a ${kind} setting is 400 SETTING_UNRESOLVABLE and creates nothing`, async () => {
          await expectError(
            await call(siteId("refused"), {
              method: "PUT",
              body: {
                properties: siteBody("refused"),
                settings: { values: { VALUE: value } },
              },
            }),
            400,
            "SETTING_UNRESOLVABLE",
          );
          await expectNothingCreated("refused");
        });
      }
    });

    describe("deploy now", () => {
      const deployPath = (name: string) => `${siteId(name)}/deploy`;

      beforeAll(async () => {
        await createSite("deploy-a", siteBody("deploy-a"));
        await createSite("paused", siteBody("paused"));
        await createSite("no-install", siteBody("no-install", "stranger"));
      });

      async function deployNow(name: string, body: Record<string, unknown>) {
        const response = await call(deployPath(name), { method: "POST", body });
        const text = await response.text();
        expect(`${response.status} ${text}`).toStartWith("200 ");
        return deploySiteResponseSchema.parse(JSON.parse(text));
      }

      test("with no ref it deploys the production branch head", async () => {
        const target = await requireTarget("deploy-a");
        const { deploymentId } = await deployNow("deploy-a", {});
        const row = await deploymentById(deploymentId);
        expect(row.targetId).toBe(target.id);
        expect(row.kind).toBe("production");
        expect(row.gitRef).toBe("main");
        expect(row.gitSha).toBe(SHA_MAIN);
      });

      test("a non-production branch deploys as a preview of that branch", async () => {
        const { deploymentId } = await deployNow("deploy-a", {
          ref: "feature/y",
        });
        const row = await deploymentById(deploymentId);
        expect(row.kind).toBe("preview");
        expect(row.gitRef).toBe("feature/y");
        expect(row.gitSha).toBe(SHA_FEATURE);
      });

      test("the production branch named explicitly deploys to production", async () => {
        const { deploymentId } = await deployNow("deploy-a", { ref: "main" });
        const row = await deploymentById(deploymentId);
        expect(row.kind).toBe("production");
        expect(row.gitSha).toBe(SHA_MAIN);
      });

      test("each deploy-now queues a new deployment", async () => {
        const target = await requireTarget("deploy-a");
        const before = (await deploymentsOf(target.id)).length;
        const { deploymentId } = await deployNow("deploy-a", {});
        const after = await deploymentsOf(target.id);
        expect(after).toHaveLength(before + 1);
        expect(after.map((row) => row.id)).toContain(deploymentId);
      });

      test("a paused site is 409 TARGET_PAUSED and queues nothing", async () => {
        const target = await requireTarget("paused");
        await db
          .update(deployTargets)
          .set({ pausedAt: new Date() })
          .where(eq(deployTargets.id, target.id));
        const before = (await deploymentsOf(target.id)).length;
        await expectError(
          await call(deployPath("paused"), { method: "POST", body: {} }),
          409,
          "TARGET_PAUSED",
        );
        expect(await deploymentsOf(target.id)).toHaveLength(before);
      });

      test("an unknown site is 404 SITE_NOT_FOUND", async () => {
        await expectError(
          await call(deployPath("never-created"), { method: "POST", body: {} }),
          404,
          "SITE_NOT_FOUND",
        );
      });

      test("a target with no GitHub installation is 400 GIT_SHA_REQUIRED", async () => {
        expect(
          (await requireTarget("no-install")).githubInstallationId,
        ).toBeNull();
        await expectError(
          await call(deployPath("no-install"), { method: "POST", body: {} }),
          400,
          "GIT_SHA_REQUIRED",
        );
      });

      test("an unknown ref is a GitHub error, not a 500", async () => {
        const target = await requireTarget("deploy-a");
        const before = (await deploymentsOf(target.id)).length;
        const response = await call(deployPath("deploy-a"), {
          method: "POST",
          body: { ref: "no-such-branch" },
        });
        const text = await response.text();
        expect([403, 404, 429, 502]).toContain(response.status);
        expect(
          platformErrorResponseSchema.parse(JSON.parse(text)).error.code,
        ).toBe("GITHUB_ERROR");
        expect(await deploymentsOf(target.id)).toHaveLength(before);
      });

      const refusals: [number, number][] = [
        [403, 403],
        [404, 404],
        [429, 429],
        [500, 502],
      ];
      for (const [upstream, expected] of refusals) {
        test(`GitHub answering ${upstream} for the ref is ${expected} GITHUB_ERROR`, async () => {
          for (const path of [
            "/repos/denizlg24/deploy-a/commits/main",
            "/repos/denizlg24/deploy-a/branches/main",
            "/repos/denizlg24/deploy-a/git/ref/heads/main",
            "/repos/denizlg24/deploy-a/git/refs/heads/main",
          ]) {
            github.failures.set(path, upstream);
          }
          await expectError(
            await call(deployPath("deploy-a"), { method: "POST", body: {} }),
            expected,
            "GITHUB_ERROR",
          );
        });
      }

      test("an empty ref is a 400", async () => {
        const response = await call(deployPath("deploy-a"), {
          method: "POST",
          body: { ref: "" },
        });
        expect(response.status).toBe(400);
      });

      test("with no deploy agent it is 503 DEPLOY_AGENT_NOT_CONFIGURED", async () => {
        await expectError(
          await request(agentlessApp, deployPath("deploy-a"), {
            method: "POST",
            body: {},
          }),
          503,
          "DEPLOY_AGENT_NOT_CONFIGURED",
        );
      });
    });

    test("the fake GitHub answered every request the API made", () => {
      expect(github.unmatched).toEqual([]);
    });
  },
);
