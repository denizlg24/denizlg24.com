import { createHmac, randomBytes } from "node:crypto";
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
} from "@repo/cloud-core";
import {
  deployBranchRules,
  deployDomains,
  deployEnvironments,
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
import type { EnvoyEnvSource } from "@repo/cloud-core/deploy";
import {
  createDataProvider,
  createProviderRegistry,
  createRootKeyRing,
  createWebProvider,
  type RootKeyRing,
  type Scheduler,
} from "@repo/cloud-core/platform";
import type {
  DbType,
  DeploymentKind,
  DeploymentPhase,
  DeploymentStatus,
} from "@repo/schemas/cloud";
import {
  acceptedWriteSchema,
  formatResourceId,
  operationSchema,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import { asc, eq, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { GithubSurfaces } from "../deploy/github-surfaces";
import { ForgeOps } from "../deploy/ops";
import { DeployAgentProxy } from "../deploy/proxy";
import { deployRoutes } from "../deploy/routes";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import type { FakeGithub } from "./fake-github.test-support";
import { resourceManagerRoutes } from "./routes";

const API = "https://api.denizlg24.com";
const BASE = `${API}/platform/v1`;
const PROJECT = "host-proj";
/** The other platform suites' secret: signing keys outlive one file's run. */
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";

/** `FakeGithub`'s webhook secret, which signs the deliveries a test sends. */
const WEBHOOK_SECRET = "fake-github-webhook-secret";
/** The mention that addresses the App in a pull request comment. */
export const APP_SLUG = "forge-fake";
export const INSTALLATION = 11;

const AGENT_TOKEN = "b".repeat(48);
export const DATABASE_SECRET = "deploy-host-test-database-encryption-secret";
export const ENV_ENCRYPTION_KEY =
  "deploy-host-test-env-encryption-key-32-bytes";
export const S3_CREDENTIAL_KEY = "deploy-host-test-s3-credential-key-32-bytes";
export const DATABASE_HOSTS = {
  postgresInternal: "postgres:5432",
  postgresExternal: "pg.denizlg24.test:5433",
  mongodbInternal: "mongodb:27017",
  mongodbExternal: "mongo.denizlg24.test:27018",
  redisInternal: "redis:6379",
  redisExternal: "redis.denizlg24.test:6380",
};

type ProvisionTarget = Parameters<Provisioner["provision"]>[0];

/** An engine that accepts everything and keeps what it was asked to create. */
class RecordingProvisioner implements Provisioner {
  readonly provisioned: ProvisionTarget[] = [];

  constructor(readonly type: DbType) {}

  async provision(target: ProvisionTarget): Promise<void> {
    this.provisioned.push(target);
  }

  async deprovision(): Promise<void> {}
}

class OpenRateLimitStore implements PeekableRateLimitStore {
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

function hex(length: number): string {
  return randomBytes(length).toString("hex").slice(0, length);
}

export interface Call {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface DeploymentSeed {
  id?: string;
  kind?: DeploymentKind;
  environmentId?: string | null;
  status: DeploymentStatus;
  phase?: DeploymentPhase | null;
  sha: string;
  ref?: string;
  error?: string | null;
  prNumber?: number | null;
  /** Seconds after a fixed past instant; orders the target's history. */
  at: number;
  readyAt?: number | null;
}

const HISTORY = Date.parse("2026-12-01T12:00:00.000Z");

/**
 * An API host wired with the real deploy routes, web provider and GitHub
 * client, over a disposable Postgres. Faked boundaries: GitHub (`FakeGithub`),
 * the deploy agent (a fetch stub behind the real proxy), Cloudflare (absent),
 * the storage root and the data engines. The operation scheduler is manual, so
 * an accepted write runs when `createSite`/`write` drains it.
 *
 * `agentless` and `githubless` are the same database behind a host with no
 * deploy agent, and one with no GitHub App.
 */
export function createDeployHost(options: {
  databaseUrl: string | undefined;
  group: string;
  github: FakeGithub;
  /** Shared with a script the test runs; a throwaway ring otherwise. */
  kms?: RootKeyRing;
  /** Envoy's values for a linked target; no Envoy otherwise. */
  envoyEnv?: EnvoyEnvSource;
}) {
  const { github, group } = options;
  const db = createDb(options.databaseUrl ?? "postgresql://unset/unset_test", {
    max: 4,
  });
  const auth = createCloudAuth({
    baseURL: API,
    cookieDomain: ".denizlg24.com",
    db,
    secret: AUTH_SECRET,
    trustedOrigins: [],
  });
  const kms =
    options.kms ?? createRootKeyRing(new Map([["root-1", randomBytes(32)]]));
  const engines = {
    postgres: new RecordingProvisioner("postgres"),
    mongodb: new RecordingProvisioner("mongodb"),
    redis: new RecordingProvisioner("redis"),
  };
  const provisioners = createProvisionerRegistry([
    engines.postgres,
    engines.mongodb,
    engines.redis,
  ]);
  const search = {
    createKey: async () => ({ key: "unused", uid: crypto.randomUUID() }),
    deleteKey: async () => ({}),
  };
  /** `<method> <path>` of every call the deploy agent received. */
  const agentCalls: string[] = [];
  const agent = new DeployAgentProxy({
    baseUrl: "http://forge-agent.test:4010",
    token: "a".repeat(48),
    fetchImplementation: Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        agentCalls.push(`${request.method} ${new URL(request.url).pathname}`);
        return Response.json({});
      },
      { preconnect: fetch.preconnect },
    ),
  });

  const pending: (() => Promise<void>)[] = [];
  const schedule: Scheduler = (task) => {
    pending.push(task);
  };
  async function drain(): Promise<void> {
    for (let task = pending.shift(); task; task = pending.shift()) await task();
  }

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

  function buildApp(wiring: { github: boolean; agent: boolean }) {
    const surfaces = wiring.github
      ? new GithubSurfaces({
          db,
          client: github.client,
          forgeBaseUrl: "https://forge.denizlg24.test",
        })
      : null;
    const forge = new ForgeOps({
      db,
      agent,
      dns: null,
      customHostnames: null,
      zoneName: "denizlg24.com",
      github: surfaces,
    });
    const deploy = deployRoutes({
      db,
      forge,
      github: surfaces === null ? null : { client: github.client, surfaces },
      githubAppSlug: surfaces === null ? null : APP_SLUG,
      envoyEnv: options.envoyEnv ?? null,
      agentToken: AGENT_TOKEN,
      envEncryptionKey: ENV_ENCRYPTION_KEY,
      kms,
      databaseEncryptionSecret: DATABASE_SECRET,
      databaseHosts: DATABASE_HOSTS,
      meilisearchUrl: "https://search.denizlg24.test",
      s3Endpoint: "https://api.denizlg24.test",
      s3Region: "eu-west-1",
      s3CredentialEncryptionKey: S3_CREDENTIAL_KEY,
      storage: { ensureProjectRoot },
      provisioners,
      meili: search,
    });
    return createCloudApiApp({
      auth,
      db,
      isProduction: true,
      rateLimitStore: new OpenRateLimitStore(),
      trustedOrigins: [],
      deploy,
      resourceManager: resourceManagerRoutes({
        db,
        kms,
        providers: createProviderRegistry([
          createWebProvider({
            sites: deploy.siteOperations,
            domainContext: forge.domainContext,
            republishRoutes: deploy.republishSiteRoutes,
          }),
          createDataProvider({
            registry: provisioners,
            encryptionSecret: DATABASE_SECRET,
            search,
          }),
        ]),
        schedule,
        sites: wiring.agent ? deploy.siteOperations : null,
      }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "deploy-host-preview-share-secret-32-bytes",
      }),
    });
  }

  const app = buildApp({ github: true, agent: true });
  const agentless = buildApp({ github: true, agent: false });
  const githubless = buildApp({ github: false, agent: true });
  type App = typeof app;

  let cookie = "";

  function siteId(name: string): string {
    return formatResourceId({ group, type: "Deniz.Web/sites", names: [name] });
  }

  async function call(
    path: string,
    { method = "GET", body, headers = {} }: Call = {},
    target: App = app,
  ): Promise<Response> {
    const all: Record<string, string> = { cookie, ...headers };
    if (body !== undefined) all["content-type"] = "application/json";
    return await target.request(`${BASE}${path}`, {
      method,
      headers: all,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  /** Calls the legacy deploy API as the owner. */
  async function forge(
    path: string,
    { method = "GET", body }: Call = {},
  ): Promise<Response> {
    return await app.request(`${API}/api/deploy${path}`, {
      method,
      headers:
        body === undefined
          ? { cookie }
          : { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  /** Fetches a deployment's environment as the deploy agent does. */
  async function agentEnv(deploymentId: string): Promise<Response> {
    return await app.request(
      `${API}/api/deploy/agent/deployments/${deploymentId}/env`,
      { headers: { authorization: `Bearer ${AGENT_TOKEN}` } },
    );
  }

  /** Posts to the deploy agent's side of the API, as the agent. */
  async function agentPost(path: string, body: object = {}): Promise<Response> {
    return await app.request(`${API}/api/deploy/agent${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${AGENT_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  /** Sends a write, settles its operation when it is one, and checks it worked. */
  async function write(path: string, options: Call): Promise<void> {
    const response = await call(path, options);
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${text}`);
    if (response.status !== 202) return;
    const accepted = acceptedWriteSchema.parse(JSON.parse(text));
    await drain();
    const settled = operationSchema.parse(
      await (await call(`/operations/${accepted.operation.id}`)).json(),
    );
    if (settled.status !== "Succeeded")
      throw new Error(`${settled.status} ${JSON.stringify(settled.error)}`);
  }

  async function createSite(
    name: string,
    repository: { owner?: string; name: string; productionBranch?: string },
    properties: Record<string, unknown> = {},
  ): Promise<string> {
    await write(siteId(name), {
      method: "PUT",
      body: {
        properties: {
          projectSlug: PROJECT,
          repository: { owner: "denizlg24", ...repository },
          ...properties,
        },
      },
    });
    return (await target(name)).id;
  }

  async function target(name: string) {
    const [row] = await db
      .select()
      .from(deployTargets)
      .where(eq(deployTargets.name, name));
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

  /** Replaces a target's deployment history; returns the ids in seed order. */
  async function setHistory(
    targetId: string,
    seeds: DeploymentSeed[],
  ): Promise<string[]> {
    await db.delete(deployments).where(eq(deployments.targetId, targetId));
    const ids: string[] = [];
    for (const seed of seeds) {
      const id = seed.id ?? crypto.randomUUID();
      const readyAt =
        seed.readyAt === undefined
          ? seed.status === "ready"
            ? seed.at
            : null
          : seed.readyAt;
      await db.insert(deployments).values({
        id,
        targetId,
        kind: seed.kind ?? "production",
        environmentId: seed.environmentId ?? null,
        status: seed.status,
        phase: seed.phase ?? null,
        gitRef: seed.ref ?? "main",
        gitSha: seed.sha,
        hostname: `d-${hex(16)}.forge.test`,
        memoryReservationMb: 256,
        memoryCeilingMb: 1_024,
        error: seed.error ?? null,
        triggeredBy: "git",
        prNumber: seed.prNumber ?? null,
        readyAt: readyAt === null ? null : new Date(HISTORY + readyAt * 1_000),
        createdAt: new Date(HISTORY + seed.at * 1_000),
      });
      ids.push(id);
    }
    return ids;
  }

  /** An environment of the target that an exact branch rule routes to. */
  async function addEnvironment(
    targetId: string,
    name: string,
    branch: string,
  ): Promise<string> {
    const [environment] = await db
      .insert(deployEnvironments)
      .values({ targetId, name, hostname: `${name}-${hex(8)}.forge.test` })
      .returning({ id: deployEnvironments.id });
    if (environment === undefined) throw new Error("no environment");
    await db
      .insert(deployBranchRules)
      .values({ targetId, environmentId: environment.id, pattern: branch });
    return environment.id;
  }

  /** Delivers a signed GitHub webhook to the deploy routes. */
  async function deliver(event: string, payload: unknown): Promise<Response> {
    const body = JSON.stringify(payload);
    const signature = createHmac("sha256", WEBHOOK_SECRET)
      .update(body)
      .digest("hex");
    return await app.request(`${API}/api/deploy/hooks/github`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": crypto.randomUUID(),
        "x-hub-signature-256": `sha256=${signature}`,
      },
      body,
    });
  }

  async function seedOwner(): Promise<string> {
    const id = crypto.randomUUID();
    const username = "deploy-host-owner";
    const password = `${username}-password-123`;
    const email = `${username}@example.com`;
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
      email,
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
      email,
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
    return id;
  }

  /** Truncates every table the host writes, then seeds the owner and group. */
  async function setUp(): Promise<void> {
    const name = new URL(options.databaseUrl ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployBranchRules}, ${deployEnvironments}, ${deployDomains}, ${deployTargets}, ${deployGithubInstallations}, ${resourceConnections}, ${resources}, ${projects}, ${folders}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    const ownerId = await seedOwner();
    await db.insert(projects).values({ name: PROJECT, slug: PROJECT, ownerId });
    for (const installation of github.installations) {
      await db.insert(deployGithubInstallations).values({
        installationId: installation.id,
        accountLogin: installation.login,
        accountType: installation.type,
        repositorySelection: installation.selection,
        repositories: installation.repos.map(({ owner, name }) => ({
          owner,
          name,
        })),
      });
    }
    await write(`/resourceGroups/${group}`, { method: "PUT", body: {} });
  }

  async function tearDown(): Promise<void> {
    pending.length = 0;
    await db.$client.end({ timeout: 5 });
  }

  return {
    addEnvironment,
    agentCalls,
    agentEnv,
    agentPost,
    agentless,
    app,
    call,
    createSite,
    db,
    deliver,
    deploymentsOf,
    engines,
    forge,
    githubless,
    pending,
    setHistory,
    setUp,
    siteId,
    target,
    tearDown,
    write,
  };
}

/** `<status> <code>`, or the raw body when it is not a platform error. */
export async function errorOf(response: Response): Promise<string> {
  const text = await response.text();
  const parsed = platformErrorResponseSchema.safeParse(JSON.parse(text));
  return `${response.status} ${parsed.success ? parsed.data.error.code : text}`;
}
