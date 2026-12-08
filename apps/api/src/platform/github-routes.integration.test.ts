import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  CREDENTIAL_ACCOUNT_ISSUER,
  createDb,
  type PeekableRateLimitStore,
  type RateLimitDecision,
} from "@repo/cloud-core";
import {
  deployGithubInstallations,
  rmActivity,
  rmLocks,
  rmOperations,
  rmReferences,
  rmResourceGroups,
  rmResources,
  users,
} from "@repo/cloud-core/db/schema";
import {
  githubBadgeListSchema,
  githubBranchListSchema,
  githubConnectionSchema,
  githubDetectSchema,
  githubInstallationListSchema,
  githubRepositoryListSchema,
  githubTreeSchema,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import { eq, sql } from "drizzle-orm";

import { createCloudApiApp } from "../app";
import { createCloudAuth } from "../auth/better-auth";
import { createGithubBrowser } from "../deploy/github-browse";
import { FakeGithub, type FakeInstallation } from "./fake-github.test-support";
import { resourceManagerRoutes } from "./routes";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry and GitHub installation tables are truncated.
 *
 * The one boundary faked is GitHub itself: a real `GithubAppClient` whose
 * fetch is an in-memory GitHub (`FakeGithub`). Installations reach the
 * database only through `POST /github/installations/sync`; registry sites are
 * planted rows, since the routes only read them.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const API = "https://api.denizlg24.com";
const AUTH_SECRET = "platform-routes-better-auth-secret-at-least-32-characters";
const BASE = `${API}/platform/v1`;
const GH = `${BASE}/github`;
const APP_SLUG = "forge-fake";

const SHA_MAIN = "a".repeat(40);
const SHA_FEATURE = "b".repeat(40);

const pkg = (body: Record<string, unknown>) => JSON.stringify(body);

const NEXT_TREE = {
  "": ["src/", "app/", "readme.md", "pnpm-lock.yaml", "package.json"],
  "package.json": pkg({
    scripts: { build: "next build", start: "next start" },
    dependencies: { next: "15.0.0" },
  }),
  "pnpm-lock.yaml": "lockfileVersion: '9.0'",
  "readme.md": "# alpha",
  app: ["page.tsx"],
  "app/page.tsx": "export default function Page() {}",
  src: ["lib/", "index.ts", "env.ts"],
  "src/index.ts": "export {};",
  "src/env.ts": "export {};",
  "src/lib": ["util.ts"],
  "src/lib/util.ts": "export {};",
};

const VITE_TREE = {
  "": ["package.json", "bun.lock"],
  "package.json": pkg({
    scripts: { build: "vite build" },
    dependencies: { vite: "5.0.0" },
  }),
  "bun.lock": "{}",
};

const TURBO_TREE = {
  "": ["package.json", "bun.lock", "turbo.json", "apps/"],
  "package.json": pkg({ workspaces: ["apps/*"] }),
  "bun.lock": "{}",
  "turbo.json": JSON.stringify({ tasks: { build: {} } }),
  apps: ["web/"],
  "apps/web": ["package.json"],
  "apps/web/package.json": pkg({
    name: "web",
    scripts: { build: "next build", start: "next start" },
    dependencies: { next: "15.0.0" },
  }),
};

function installations(): FakeInstallation[] {
  return [
    {
      id: 11,
      login: "denizlg24",
      type: "User",
      selection: "all",
      suspendedAt: null,
      repos: [
        {
          owner: "denizlg24",
          name: "alpha-site",
          private: true,
          pushedAt: "2026-12-05T10:00:00Z",
          description: "Alpha",
          branches: { main: SHA_MAIN, "feature/x": SHA_FEATURE },
          trees: { main: NEXT_TREE, "feature/x": VITE_TREE },
        },
        {
          owner: "denizlg24",
          name: "mono",
          pushedAt: "2026-12-07T09:00:00Z",
          description: null,
          branches: { main: "c".repeat(40) },
          trees: { main: TURBO_TREE },
        },
        {
          owner: "denizlg24",
          name: "old",
          pushedAt: "2026-11-01T00:00:00Z",
          description: "Old one",
          branches: { main: "d".repeat(40) },
          trees: { main: VITE_TREE },
        },
        {
          owner: "denizlg24",
          name: "flaky",
          pushedAt: "2026-12-02T00:00:00Z",
          description: null,
          branches: { main: "e".repeat(40) },
          trees: { main: VITE_TREE },
        },
      ],
    },
    {
      id: 22,
      login: "acme-org",
      type: "Organization",
      selection: "selected",
      suspendedAt: null,
      repos: [
        {
          owner: "acme-org",
          name: "shop",
          defaultBranch: "trunk",
          pushedAt: "2026-12-06T12:00:00Z",
          description: "Shop",
          branches: { trunk: "f".repeat(40) },
          trees: { trunk: VITE_TREE },
        },
      ],
    },
    {
      id: 33,
      login: "sleepy",
      type: "User",
      selection: "all",
      suspendedAt: "2026-10-01T00:00:00Z",
      repos: [
        {
          owner: "sleepy",
          name: "hidden",
          pushedAt: "2026-12-08T00:00:00Z",
          description: null,
          branches: { main: "1".repeat(40) },
          trees: { main: VITE_TREE },
        },
      ],
    },
    {
      id: 44,
      login: "broken-org",
      type: "Organization",
      selection: "all",
      suspendedAt: null,
      repos: [
        {
          owner: "broken-org",
          name: "thing",
          pushedAt: "2026-12-04T00:00:00Z",
          description: null,
          branches: { main: "2".repeat(40) },
          trees: { main: VITE_TREE },
        },
      ],
    },
  ];
}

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

function siteProperties(owner: string, name: string) {
  return {
    projectSlug: `proj-${name.toLowerCase()}`,
    repository: { owner, name, productionBranch: "main" },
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
    memoryReservationMb: 256,
    memoryLimitMb: null,
    cpuLimit: 10,
    autoDeploy: true,
    previewDeploys: true,
    pausedAt: null,
  };
}

interface Call {
  method?: string;
  body?: unknown;
}

describeDb("/platform/v1/github", () => {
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

  const github = new FakeGithub(installations());

  function appWith(
    browser: ReturnType<typeof createGithubBrowser> | undefined,
  ) {
    return createCloudApiApp({
      auth,
      db,
      isProduction: true,
      rateLimitStore: new MemoryRateLimitStore(),
      trustedOrigins: [],
      resourceManager: resourceManagerRoutes({
        db,
        kms: null,
        ...(browser === undefined ? {} : { github: browser }),
      }),
    });
  }

  const app = appWith(
    createGithubBrowser({
      db,
      github: { client: github.client },
      appSlug: APP_SLUG,
    }),
  );
  const unconfiguredApp = appWith(
    createGithubBrowser({ db, github: null, appSlug: null }),
  );
  const unwiredApp = appWith(undefined);

  let superCookie = "";

  async function seedOwner(username: string): Promise<string> {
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

  async function request(
    target: ReturnType<typeof appWith>,
    path: string,
    { method = "GET", body }: Call = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { cookie: superCookie };
    if (body !== undefined) headers["content-type"] = "application/json";
    return await target.request(`${GH}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function call(path: string, options: Call = {}): Promise<Response> {
    return await request(app, path, options);
  }

  async function ok(response: Response): Promise<unknown> {
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    return JSON.parse(text);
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

  async function plantSite(
    group: string,
    name: string,
    owner: string,
    repo: string,
  ): Promise<void> {
    const [row] = await db
      .select({ id: rmResourceGroups.id })
      .from(rmResourceGroups)
      .where(eq(rmResourceGroups.name, group));
    if (row === undefined) throw new Error(`no group ${group}`);
    await db.insert(rmResources).values({
      groupId: row.id,
      type: "Deniz.Web/sites",
      name,
      properties: siteProperties(owner, repo),
      createdBy: "backfill",
      lastModifiedBy: "backfill",
    });
  }

  beforeAll(async () => {
    const name = new URL(DATABASE_URL ?? "").pathname.slice(1);
    if (!name.endsWith("_test"))
      throw new Error("PLATFORM_TEST_DATABASE_URL must end in _test");
    await db.execute(
      sql`TRUNCATE TABLE ${deployGithubInstallations}, ${rmActivity}, ${rmLocks}, ${rmOperations}, ${rmReferences}, ${rmResources}, ${rmResourceGroups}, ${authSession}, ${authVerification}, ${authUser}, ${users} CASCADE`,
    );
    superCookie = await seedOwner("github-owner");
    for (const group of ["gh", "gh-two"]) {
      const response = await app.request(`${BASE}/resourceGroups/${group}`, {
        method: "PUT",
        headers: { cookie: superCookie, "content-type": "application/json" },
        body: "{}",
      });
      expect([200, 201]).toContain(response.status);
    }
    await plantSite("gh", "alpha", "DenizLG24", "Alpha-Site");
    await plantSite("gh-two", "alpha-preview", "denizlg24", "alpha-site");
    await plantSite("gh", "shop", "acme-org", "shop");
    await plantSite("gh", "unrelated", "denizlg24", "elsewhere");

    const synced = await call("/installations/sync", { method: "POST" });
    expect(synced.status).toBe(200);
  });

  afterEach(() => {
    github.failures.clear();
    github.failingInstallations.clear();
  });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  describe("connection and installations", () => {
    const expectedInstallations = [
      {
        installationId: 11,
        accountLogin: "denizlg24",
        accountType: "User",
        repositorySelection: "all",
        suspended: false,
      },
      {
        installationId: 22,
        accountLogin: "acme-org",
        accountType: "Organization",
        repositorySelection: "selected",
        suspended: false,
      },
      {
        installationId: 33,
        accountLogin: "sleepy",
        accountType: "User",
        repositorySelection: "all",
        suspended: true,
      },
      {
        installationId: 44,
        accountLogin: "broken-org",
        accountType: "Organization",
        repositorySelection: "all",
        suspended: false,
      },
    ];

    test("sync answers the installations GitHub reports", async () => {
      const body = githubInstallationListSchema.parse(
        await ok(await call("/installations/sync", { method: "POST" })),
      );
      expect(
        [...body].sort((a, b) => a.installationId - b.installationId),
      ).toEqual(expectedInstallations);
    });

    test("the connection reports configured, the install link and the stored installations", async () => {
      const body = githubConnectionSchema.parse(
        await ok(await call("/connection")),
      );
      expect(body.configured).toBe(true);
      expect(body.installUrl).not.toBeNull();
      expect(body.installUrl ?? "").toContain(APP_SLUG);
      expect(
        [...body.installations].sort(
          (a, b) => a.installationId - b.installationId,
        ),
      ).toEqual(expectedInstallations);
    });

    test("the connection has no install link when the App has no slug", async () => {
      const noSlug = appWith(
        createGithubBrowser({
          db,
          github: { client: github.client },
          appSlug: null,
        }),
      );
      const body = githubConnectionSchema.parse(
        await ok(await request(noSlug, "/connection")),
      );
      expect(body.installUrl).toBeNull();
      expect(body.configured).toBe(true);
    });
  });

  describe("repositories", () => {
    async function repositories() {
      return githubRepositoryListSchema.parse(
        await ok(await call("/repositories")),
      );
    }

    test("lists every visible repository, newest push first", async () => {
      const list = await repositories();
      expect(list.map((repo) => repo.fullName)).toEqual([
        "denizlg24/mono",
        "acme-org/shop",
        "denizlg24/alpha-site",
        "broken-org/thing",
        "denizlg24/flaky",
        "denizlg24/old",
      ]);
    });

    test("a repository carries its GitHub fields and the installation that sees it", async () => {
      const alpha = (await repositories()).find(
        (repo) => repo.fullName === "denizlg24/alpha-site",
      );
      if (alpha === undefined) throw new Error("alpha-site not listed");
      expect({ ...alpha, sites: [] }).toEqual({
        owner: "denizlg24",
        name: "alpha-site",
        fullName: "denizlg24/alpha-site",
        private: true,
        defaultBranch: "main",
        pushedAt: alpha.pushedAt,
        description: "Alpha",
        installationId: 11,
        sites: [],
      });
      expect(Date.parse(alpha.pushedAt ?? "")).toBe(
        Date.parse("2026-12-05T10:00:00Z"),
      );
      const shop = (await repositories()).find(
        (repo) => repo.fullName === "acme-org/shop",
      );
      expect(shop?.installationId).toBe(22);
      expect(shop?.defaultBranch).toBe("trunk");
      expect(shop?.description).toBe("Shop");
      const mono = (await repositories()).find(
        (repo) => repo.fullName === "denizlg24/mono",
      );
      expect(mono?.description).toBeNull();
      expect(mono?.private).toBe(false);
    });

    test("sites built from a repository are listed on it, matched case-insensitively", async () => {
      const list = await repositories();
      const sitesOf = (fullName: string) =>
        [
          ...(list.find((repo) => repo.fullName === fullName)?.sites ?? []),
        ].sort((a, b) =>
          a.group === b.group
            ? a.name < b.name
              ? -1
              : 1
            : a.group < b.group
              ? -1
              : 1,
        );
      expect(sitesOf("denizlg24/alpha-site")).toEqual([
        { group: "gh", name: "alpha" },
        { group: "gh-two", name: "alpha-preview" },
      ]);
      expect(sitesOf("acme-org/shop")).toEqual([{ group: "gh", name: "shop" }]);
      expect(sitesOf("denizlg24/mono")).toEqual([]);
    });

    test("a suspended installation's repositories are not listed", async () => {
      const names = (await repositories()).map((repo) => repo.fullName);
      expect(names).not.toContain("sleepy/hidden");
    });

    test("one installation failing leaves the others' repositories listed", async () => {
      github.failingInstallations.add(44);
      const names = (await repositories()).map((repo) => repo.fullName);
      expect(names).toEqual([
        "denizlg24/mono",
        "acme-org/shop",
        "denizlg24/alpha-site",
        "denizlg24/flaky",
        "denizlg24/old",
      ]);
    });
  });

  describe("branches", () => {
    test("lists a repository's branches with their head SHAs", async () => {
      const body = githubBranchListSchema.parse(
        await ok(await call("/repositories/denizlg24/alpha-site/branches")),
      );
      expect([...body].sort((a, b) => (a.name < b.name ? -1 : 1))).toEqual([
        { name: "feature/x", sha: SHA_FEATURE },
        { name: "main", sha: SHA_MAIN },
      ]);
    });

    test("a repository no installation sees is 404 INSTALLATION_NOT_FOUND", async () => {
      await expectError(
        await call("/repositories/stranger/nothing/branches"),
        404,
        "INSTALLATION_NOT_FOUND",
      );
    });

    test("an owner longer than 128 characters is 400 INVALID_INPUT", async () => {
      await expectError(
        await call(`/repositories/${"o".repeat(129)}/alpha-site/branches`),
        400,
        "INVALID_INPUT",
      );
    });

    const passThrough: [number, number][] = [
      [403, 403],
      [404, 404],
      [429, 429],
      [500, 502],
      [503, 502],
    ];
    for (const [upstream, expected] of passThrough) {
      test(`GitHub answering ${upstream} is ${expected} GITHUB_ERROR`, async () => {
        github.failures.set("/repos/denizlg24/flaky/branches", upstream);
        await expectError(
          await call("/repositories/denizlg24/flaky/branches"),
          expected,
          "GITHUB_ERROR",
        );
      });
    }
  });

  describe("tree", () => {
    test("lists the root directory, directories first, then by name", async () => {
      const body = githubTreeSchema.parse(
        await ok(await call("/repositories/denizlg24/alpha-site/tree")),
      );
      expect(body).toEqual([
        { path: "app", name: "app", type: "dir" },
        { path: "src", name: "src", type: "dir" },
        { path: "package.json", name: "package.json", type: "file" },
        { path: "pnpm-lock.yaml", name: "pnpm-lock.yaml", type: "file" },
        { path: "readme.md", name: "readme.md", type: "file" },
      ]);
    });

    test("lists a subdirectory with repository-relative paths", async () => {
      const body = githubTreeSchema.parse(
        await ok(
          await call("/repositories/denizlg24/alpha-site/tree?path=src"),
        ),
      );
      expect(body).toEqual([
        { path: "src/lib", name: "lib", type: "dir" },
        { path: "src/env.ts", name: "env.ts", type: "file" },
        { path: "src/index.ts", name: "index.ts", type: "file" },
      ]);
    });

    test("an explicit ref lists that ref's tree", async () => {
      const body = githubTreeSchema.parse(
        await ok(
          await call(
            `/repositories/denizlg24/alpha-site/tree?path=&ref=${encodeURIComponent("feature/x")}`,
          ),
        ),
      );
      expect(body).toEqual([
        { path: "bun.lock", name: "bun.lock", type: "file" },
        { path: "package.json", name: "package.json", type: "file" },
      ]);
    });

    test("a missing path is 404 DIRECTORY_NOT_FOUND", async () => {
      await expectError(
        await call("/repositories/denizlg24/alpha-site/tree?path=nope"),
        404,
        "DIRECTORY_NOT_FOUND",
      );
    });

    test("a path over 1024 characters is 400 INVALID_INPUT", async () => {
      await expectError(
        await call(
          `/repositories/denizlg24/alpha-site/tree?path=${"a".repeat(1_025)}`,
        ),
        400,
        "INVALID_INPUT",
      );
    });

    test("a repository no installation sees is 404 INSTALLATION_NOT_FOUND", async () => {
      await expectError(
        await call("/repositories/stranger/nothing/tree"),
        404,
        "INSTALLATION_NOT_FOUND",
      );
    });
  });

  describe("detect", () => {
    test("resolves a Next.js repository's build from its root", async () => {
      const body = githubDetectSchema.parse(
        await ok(await call("/repositories/denizlg24/alpha-site/detect")),
      );
      expect(body.resolved.framework).toBe("nextjs");
      expect(body.resolved.installCommand).toEqual({
        value: "pnpm install --frozen-lockfile",
        source: "preset",
      });
      expect(body.workspace.packageManager).toBe("pnpm");
      expect(body.workspace.isTurbo).toBe(false);
      expect(body.presets.map((preset) => preset.id)).toContain("nextjs");
    });

    test("resolves a workspace inside a turbo monorepo from dir", async () => {
      const body = githubDetectSchema.parse(
        await ok(
          await call("/repositories/denizlg24/mono/detect?dir=apps/web"),
        ),
      );
      expect(body.resolved.framework).toBe("nextjs");
      expect(body.resolved.buildCommand.value).toBe(
        "bunx --bun turbo run build --filter=web",
      );
      expect(body.workspace.isTurbo).toBe(true);
      expect(body.workspace.isMonorepo).toBe(true);
    });

    test("detects at the given ref", async () => {
      const body = githubDetectSchema.parse(
        await ok(
          await call(
            `/repositories/denizlg24/alpha-site/detect?ref=${encodeURIComponent("feature/x")}`,
          ),
        ),
      );
      expect(body.resolved.framework).toBe("vite");
      expect(body.workspace.packageManager).toBe("bun");
    });

    test("a forced framework replaces the detected one", async () => {
      const body = githubDetectSchema.parse(
        await ok(
          await call(
            "/repositories/denizlg24/alpha-site/detect?framework=vite",
          ),
        ),
      );
      expect(body.resolved.framework).toBe("vite");
    });

    test("a framework over 64 characters is 400 INVALID_INPUT", async () => {
      await expectError(
        await call(
          `/repositories/denizlg24/alpha-site/detect?framework=${"f".repeat(65)}`,
        ),
        400,
        "INVALID_INPUT",
      );
    });
  });

  describe("badges", () => {
    test("badges each requested repository, with nulls for one the App cannot see", async () => {
      const body = githubBadgeListSchema.parse(
        await ok(
          await call("/badges", {
            method: "POST",
            body: {
              repos: [
                { owner: "denizlg24", name: "alpha-site" },
                { owner: "denizlg24", name: "mono" },
                { owner: "stranger", name: "nothing" },
              ],
            },
          }),
        ),
      );
      expect(body).toHaveLength(3);
      const badge = (owner: string, name: string) =>
        body.find((entry) => entry.owner === owner && entry.name === name);

      const alpha = badge("denizlg24", "alpha-site");
      expect(alpha?.framework).toBe("nextjs");
      expect(typeof alpha?.frameworkLabel).toBe("string");
      expect(alpha?.isTurbo).toBe(false);

      expect(badge("denizlg24", "mono")?.isTurbo).toBe(true);

      expect(badge("stranger", "nothing")).toEqual({
        owner: "stranger",
        name: "nothing",
        framework: null,
        frameworkLabel: null,
        isTurbo: false,
      });
    });

    test("thirty repositories is accepted", async () => {
      const repos = Array.from({ length: 30 }, (_, index) => ({
        owner: "stranger",
        name: `repo-${index}`,
      }));
      const body = githubBadgeListSchema.parse(
        await ok(await call("/badges", { method: "POST", body: { repos } })),
      );
      expect(body).toHaveLength(30);
      expect(body.every((entry) => entry.framework === null)).toBe(true);
    });

    test("no repositories is 400 INVALID_INPUT", async () => {
      await expectError(
        await call("/badges", { method: "POST", body: { repos: [] } }),
        400,
        "INVALID_INPUT",
      );
    });

    test("thirty-one repositories is 400 INVALID_INPUT", async () => {
      const repos = Array.from({ length: 31 }, (_, index) => ({
        owner: "denizlg24",
        name: `repo-${index}`,
      }));
      await expectError(
        await call("/badges", { method: "POST", body: { repos } }),
        400,
        "INVALID_INPUT",
      );
    });
  });

  describe("without a GitHub App", () => {
    const routes: [string, Call][] = [
      ["/installations/sync", { method: "POST" }],
      ["/repositories", {}],
      ["/repositories/denizlg24/alpha-site/branches", {}],
      ["/repositories/denizlg24/alpha-site/tree", {}],
      ["/repositories/denizlg24/alpha-site/detect", {}],
      [
        "/badges",
        {
          method: "POST",
          body: { repos: [{ owner: "denizlg24", name: "alpha-site" }] },
        },
      ],
    ];

    test("the connection answers 200 unconfigured with no installations", async () => {
      const body = githubConnectionSchema.parse(
        await ok(await request(unconfiguredApp, "/connection")),
      );
      expect(body.configured).toBe(false);
      expect(body.installations).toEqual([]);
    });

    for (const [path, options] of routes) {
      test(`${options.method ?? "GET"} ${path} is 503 GITHUB_NOT_CONFIGURED`, async () => {
        await expectError(
          await request(unconfiguredApp, path, options),
          503,
          "GITHUB_NOT_CONFIGURED",
        );
      });

      test(`${options.method ?? "GET"} ${path} with no GitHub wiring is 503 GITHUB_NOT_CONFIGURED`, async () => {
        await expectError(
          await request(unwiredApp, path, options),
          503,
          "GITHUB_NOT_CONFIGURED",
        );
      });
    }
  });

  test("the fake GitHub answered every request the routes made", () => {
    expect(github.unmatched).toEqual([]);
  });
});
