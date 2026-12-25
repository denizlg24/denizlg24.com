import { createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  type ActivityEntryInput,
  ActivityRecorder,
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
  authOauthClient,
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
  tfStateLocks,
  tfStateVersions,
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
  GITHUB_RELEASE_APPROVAL_PATH,
  GITHUB_TOKEN_EXCHANGE_PATH,
  type GithubTokenProfile,
  type GithubTokenResponse,
  githubTokenResponseSchema,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";
import { type JWTVerifyGetKey, SignJWT } from "jose";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { GithubSurfaces } from "../deploy/github-surfaces";
import { ForgeOps } from "../deploy/ops";
import { DeployAgentProxy } from "../deploy/proxy";
import { deployRoutes } from "../deploy/routes";
import { ForgeMonitor } from "../forge/monitor";
import { forgeManagementRoutes } from "../forge/routes";
import { FakeGithub } from "./fake-github.test-support";
import { memoryGithubTokenStore } from "./github-actions/store";
import { resourceManagerRoutes } from "./routes";

/**
 * A full API wired as a host with a deploy agent and a GitHub App, plus the
 * GitHub Actions exchange with a local signing key. The faked boundaries are
 * GitHub (REST and OIDC keys), the deploy agent, the data engines, Redis (the
 * exported in-memory token store) and the rate limit store.
 */
export const API = "https://api.denizlg24.com";
export const BASE = `${API}/platform/v1`;
export const REPOSITORY = "denizlg24/denizlg24.com";
export const REPOSITORY_ID = "1268692169";
export const REPOSITORY_OWNER_ID = "112947911";
export const TERRAFORM_WORKFLOW = ".github/workflows/terraform.yml";
export const MAIN = "refs/heads/main";
export const SHA_MAIN = "a".repeat(40);
export const SHA_FEATURE = "b".repeat(40);
export const ZONE = "denizlg24.com";
export const MINUTE_MS = 60_000;

/** Every platform suite shares it: `auth_jwks` outlives a suite. */
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const INSTALLATION = 21;
const REPO_NAMES = ["denizlg24.com", "other-repo"] as const;

export type Claims = Record<string, string | number | string[]>;

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const strangerRsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
export const publicKeyPem = createPublicKey(rsa.privateKey)
  .export({ type: "spki", format: "pem" })
  .toString();
export const signingKeys = {
  github: rsa.privateKey,
  stranger: strangerRsa.privateKey,
  ec: ec.privateKey,
  /** The classic confusion attack: the public key used as an HMAC secret. */
  publicKeyAsSecret: new TextEncoder().encode(publicKeyPem),
};
export const githubPublicJwk = createPublicKey(rsa.privateKey).export({
  format: "jwk",
});

/**
 * Hands out key material that fits whatever algorithm the header names, so
 * only an algorithm allowlist in the verifier can refuse the others.
 */
export const permissiveKeys: JWTVerifyGetKey = async (header) => {
  if (header.alg?.startsWith("HS")) return signingKeys.publicKeyAsSecret;
  if (header.alg?.startsWith("ES")) return ec.publicKey;
  return rsa.publicKey;
};

export function seconds(offset = 0): number {
  return Math.floor(Date.now() / 1000) + offset;
}

export function workflowRef(ref: string, repository = REPOSITORY): string {
  return `${repository}/${TERRAFORM_WORKFLOW}@${ref}`;
}

export function claimsFor(
  event: string,
  ref: string,
  overrides: Claims = {},
): Claims {
  return {
    iss: "https://token.actions.githubusercontent.com",
    aud: "deniz-cloud:terraform",
    jti: crypto.randomUUID(),
    sub: `repo:${REPOSITORY}:ref:${ref}`,
    iat: seconds(),
    nbf: seconds(),
    exp: seconds(300),
    repository: REPOSITORY,
    repository_id: REPOSITORY_ID,
    repository_owner: "denizlg24",
    repository_owner_id: REPOSITORY_OWNER_ID,
    workflow: "Terraform",
    workflow_ref: workflowRef(ref),
    job_workflow_ref: workflowRef(ref),
    event_name: event,
    ref,
    sha: SHA_MAIN,
    run_id: "20260001",
    run_attempt: "1",
    actor: "denizlg24",
    ...overrides,
  };
}

/** A pull request plan, the most common exchange. */
export function planClaims(overrides: Claims = {}): Claims {
  return claimsFor("pull_request", "refs/pull/12/merge", overrides);
}

/** A push to main in no GitHub environment, as the ungated jobs send it. */
export function pushClaims(overrides: Claims = {}): Claims {
  return claimsFor("push", MAIN, overrides);
}

/** The gated job that approves a run's plans. */
export function releaseClaims(runId: string, overrides: Claims = {}): Claims {
  return pushClaims({
    environment: "terraform-production",
    run_id: runId,
    ...overrides,
  });
}

/** A push to main from the workspace's protected environment. */
export function applyClaims(workspace: string, overrides: Claims = {}): Claims {
  return claimsFor("push", MAIN, {
    environment: `terraform-apply-${workspace}`,
    ...overrides,
  });
}

export function without(claims: Claims, name: string): Claims {
  return Object.fromEntries(
    Object.entries(claims).filter(([key]) => key !== name),
  );
}

export async function sign(
  claims: Claims,
  alg = "RS256",
  key: Parameters<SignJWT["sign"]>[0] = signingKeys.github,
): Promise<string> {
  return await new SignJWT(claims)
    .setProtectedHeader({ alg, kid: "github-test-key", typ: "JWT" })
    .sign(key);
}

export function unsigned(claims: Claims): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(claims)}.`;
}

export class AllowAllRateLimitStore implements PeekableRateLimitStore {
  async consume(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }

  async peek(): Promise<RateLimitDecision> {
    return { allowed: true, retryAfterMs: 0 };
  }
}

/** A fixed-window counter honouring the limits the app asks for. */
export class CountingRateLimitStore implements PeekableRateLimitStore {
  readonly #windows = new Map<string, { count: number; resetAt: number }>();

  async consume(
    key: string,
    max: number,
    windowMs: number,
  ): Promise<RateLimitDecision> {
    const now = Date.now();
    const current = this.#windows.get(key);
    const window =
      current === undefined || current.resetAt <= now
        ? { count: 0, resetAt: now + windowMs }
        : current;
    window.count += 1;
    this.#windows.set(key, window);
    return {
      allowed: window.count <= max,
      retryAfterMs: window.count <= max ? 0 : window.resetAt - now,
    };
  }

  async peek(key: string, max: number): Promise<RateLimitDecision> {
    const window = this.#windows.get(key);
    const blocked =
      window !== undefined &&
      window.resetAt > Date.now() &&
      window.count >= max;
    return {
      allowed: !blocked,
      retryAfterMs: blocked ? window.resetAt - Date.now() : 0,
    };
  }
}

class FakeProvisioner implements Provisioner {
  constructor(readonly type: DbType) {}

  async provision(): Promise<void> {}

  async deprovision(): Promise<void> {}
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

function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .filter((cookie) => cookie !== undefined)
    .join("; ");
}

export type Credential =
  | { kind: "owner" }
  | { kind: "none" }
  | { kind: "ci"; token: string };

export interface Call {
  method?: string;
  /** JSON-encoded unless it is already a string. */
  body?: object | string;
  headers?: Record<string, string>;
  as?: Credential;
}

export interface Minted {
  as: Credential;
  accessToken: string;
  oidcToken: string;
  runId: string;
  response: GithubTokenResponse;
}

type GithubActions = NonNullable<
  Parameters<typeof createCloudApiApp>[0]["githubActions"]
>;

interface AppOverrides {
  githubActions?: GithubActions | null;
  rateLimitStore?: PeekableRateLimitStore;
}

export function githubActionsHarness(databaseUrl: string | undefined) {
  const db = createDb(databaseUrl ?? "postgresql://unset/unset_test", {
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

  const tree = {
    "": ["package.json", "bun.lock"],
    "package.json": JSON.stringify({
      scripts: { build: "vite build" },
      dependencies: { vite: "5.0.0" },
    }),
    "bun.lock": "{}",
  };
  const github = new FakeGithub([
    {
      id: INSTALLATION,
      login: "denizlg24",
      type: "User",
      selection: "all",
      suspendedAt: null,
      repos: REPO_NAMES.map((name) => ({
        owner: "denizlg24",
        name,
        pushedAt: "2026-12-01T00:00:00Z",
        branches: {
          main: SHA_MAIN,
          release: SHA_MAIN,
          "feature/y": SHA_FEATURE,
        },
        trees: { main: tree, release: tree, "feature/y": tree },
      })),
    },
  ]);
  const surfaces = new GithubSurfaces({
    db,
    client: github.client,
    forgeBaseUrl: "https://forge.denizlg24.test",
  });
  const forgeOps = new ForgeOps({
    db,
    agent: new DeployAgentProxy({
      baseUrl: "http://forge-agent.test:4010",
      token: "a".repeat(48),
      fetchImplementation: Object.assign(async () => Response.json({}), {
        preconnect: fetch.preconnect,
      }),
    }),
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
    github: { client: github.client, surfaces },
    githubAppSlug: "forge-fake",
    envoyEnv: null,
    agentToken: "b".repeat(48),
    envEncryptionKey: "github-actions-env-encryption-key-32-bytes!",
    kms,
    databaseEncryptionSecret: "github-actions-database-encryption-secret",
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
    s3CredentialEncryptionKey: "github-actions-s3-credential-key-32-bytes",
    storage: { ensureProjectRoot },
    provisioners,
    meili: search,
  });

  const pending: (() => Promise<void>)[] = [];
  const schedule: Scheduler = (task) => {
    pending.push(task);
  };
  async function drain(): Promise<void> {
    while (pending.length > 0) await pending.shift()?.();
  }

  const recorded: ActivityEntryInput[] = [];
  const recorder = new ActivityRecorder({
    sink: async (rows) => {
      recorded.push(...rows);
    },
  });
  async function activity(): Promise<readonly ActivityEntryInput[]> {
    await recorder.flush();
    return recorded;
  }

  function appWith({
    githubActions = {
      tokens: memoryGithubTokenStore(),
      keys: permissiveKeys,
    },
    rateLimitStore = new AllowAllRateLimitStore(),
  }: AppOverrides = {}) {
    return createCloudApiApp({
      auth,
      db,
      isProduction: true,
      rateLimitStore,
      trustedOrigins: [],
      activity: { recorder },
      deploy,
      ...(githubActions === null ? {} : { githubActions }),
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
            encryptionSecret: "github-actions-database-encryption-secret",
            search,
          }),
        ]),
        schedule,
        sites: deploy.siteOperations,
      }),
      forge: forgeManagementRoutes({
        db,
        monitor: new ForgeMonitor({ db, deployAgent: null }),
        previewShareSecret: "github-actions-preview-share-secret-32b",
      }),
    });
  }

  const app = appWith();
  type App = typeof app;
  let ownerCookie = "";
  let ownerId = "";

  async function seedOwner(): Promise<void> {
    const username = "gha-owner";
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
    ownerCookie = cookieHeader(signIn.headers);
    ownerId = id;
  }

  async function reset(): Promise<void> {
    const name = new URL(databaseUrl ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployments}, ${deployDomains}, ${deployTargets}, ${deployGithubInstallations}, ${resourceConnections}, ${resources}, ${projects}, ${folders}, ${tfStateVersions}, ${tfStateLocks}, ${kvSecretVersions}, ${kvSecrets}, ${kvVaults}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authOauthClient}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    await seedOwner();
    await db.insert(deployGithubInstallations).values({
      installationId: INSTALLATION,
      accountLogin: "denizlg24",
      accountType: "User",
      repositorySelection: "all",
      repositories: REPO_NAMES.map((name) => ({ owner: "denizlg24", name })),
    });
  }

  async function close(): Promise<void> {
    pending.length = 0;
    await db.$client.end({ timeout: 5 });
  }

  /** `path` is under `/platform/v1` unless it is a full URL. */
  async function call(
    path: string,
    { method = "GET", body, headers = {}, as = { kind: "owner" } }: Call = {},
    target: App = app,
  ): Promise<Response> {
    const all: Record<string, string> = { ...headers };
    if (as.kind === "owner") all.cookie = ownerCookie;
    if (as.kind === "ci") all.authorization = `Bearer ${as.token}`;
    if (body !== undefined && all["content-type"] === undefined)
      all["content-type"] = "application/json";
    return await target.request(
      path.startsWith("https://") ? path : `${BASE}${path}`,
      {
        method,
        headers: all,
        body: typeof body === "object" ? JSON.stringify(body) : body,
      },
    );
  }

  async function exchange(
    body: object | string,
    target: App = app,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return await call(
      `${API}${GITHUB_TOKEN_EXCHANGE_PATH}`,
      { method: "POST", body, headers, as: { kind: "none" } },
      target,
    );
  }

  async function approve(
    body: object | string,
    target: App = app,
  ): Promise<Response> {
    return await call(
      `${API}${GITHUB_RELEASE_APPROVAL_PATH}`,
      { method: "POST", body, as: { kind: "none" } },
      target,
    );
  }

  let nextRun = 9_000_000;
  async function mint(
    profile: GithubTokenProfile,
    workspace: string,
    target: App = app,
  ): Promise<Minted> {
    nextRun += 1;
    const runId = String(nextRun);
    const claims = {
      plan: planClaims,
      apply: (overrides: Claims) => applyClaims(workspace, overrides),
      dev: pushClaims,
    }[profile]({ run_id: runId });
    const oidcToken = await sign(claims);
    const response = await exchange(
      { token: oidcToken, profile, workspace },
      target,
    );
    const text = await response.text();
    if (response.status !== 200)
      throw new Error(`exchange answered ${response.status} ${text}`);
    const parsed = githubTokenResponseSchema.parse(JSON.parse(text));
    return {
      as: { kind: "ci", token: parsed.accessToken },
      accessToken: parsed.accessToken,
      oidcToken,
      runId,
      response: parsed,
    };
  }

  /** The owner's write, which must succeed for the fixture to mean anything. */
  async function ownerWrite(
    path: string,
    body: object,
    method = "PUT",
  ): Promise<void> {
    const response = await call(path, { method, body });
    if (!response.ok)
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    await drain();
  }

  return {
    db,
    app,
    appWith,
    github,
    reset,
    close,
    call,
    approve,
    exchange,
    mint,
    drain,
    ownerWrite,
    activity,
    ownerId: () => ownerId,
  };
}

/** `"<status> <code>"`, so a mismatch prints the whole answer. */
export async function outcome(response: Response): Promise<string> {
  const text = await response.text();
  if (response.ok) return `${response.status}`;
  try {
    const parsed = platformErrorResponseSchema.safeParse(JSON.parse(text));
    if (parsed.success) return `${response.status} ${parsed.data.error.code}`;
  } catch {
    // Not JSON: fall through and show the raw body.
  }
  return `${response.status} <${text.slice(0, 200)}>`;
}
