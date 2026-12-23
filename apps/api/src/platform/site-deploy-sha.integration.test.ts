import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { deployTargets } from "@repo/cloud-core/db/schema";
import {
  DEPLOYMENT_STATUSES,
  type DeploymentStatus,
} from "@repo/schemas/cloud";
import { deploySiteResponseSchema } from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import {
  createDeployHost,
  type DeploymentSeed,
  errorOf,
  INSTALLATION,
} from "./deploy-host.test-support";
import { FakeGithub, type FakeRepo } from "./fake-github.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

/*
 * The repository's history:
 *
 *   ROOT --- OLD --- HEAD            main
 *     \        \
 *      \        `--- (MERGED is OLD) merged
 *       `--- SIDE                    side      (diverged from main)
 *                     HEAD --- NEXT  next      (ahead of main)
 */
const ROOT = "0a".repeat(20);
const OLD = "1b".repeat(20);
const HEAD = "2c".repeat(20);
const SIDE = "3d".repeat(20);
const NEXT = "4e".repeat(20);
const UNKNOWN = "5f".repeat(20);

const COMMITS: Record<string, string[]> = {
  [ROOT]: [],
  [OLD]: [ROOT],
  [HEAD]: [OLD],
  [SIDE]: [ROOT],
  [NEXT]: [HEAD],
};

const BRANCHES = { main: HEAD, merged: OLD, side: SIDE, next: NEXT };

const TREE = {
  "": ["package.json", "bun.lock"],
  "package.json": JSON.stringify({
    scripts: { build: "vite build" },
    dependencies: { vite: "5.0.0" },
  }),
  "bun.lock": "{}",
};

function repo(name: string, overrides: Partial<FakeRepo> = {}): FakeRepo {
  return {
    owner: "denizlg24",
    name,
    pushedAt: "2026-12-01T00:00:00Z",
    branches: { ...BRANCHES },
    trees: { main: TREE },
    commits: COMMITS,
    ...overrides,
  };
}

const IN_FLIGHT: DeploymentStatus[] = ["queued", "building", "deploying"];
const ENDED: DeploymentStatus[] = [
  "failed",
  "cancelled",
  "superseded",
  "interrupted",
];

describeDb("deploying a site by commit through /platform/v1", () => {
  const trunk = repo("trunk", {
    defaultBranch: "trunk",
    branches: { trunk: OLD, main: HEAD },
    trees: { trunk: TREE },
  });
  const branchless = repo("branchless");
  const github = new FakeGithub([
    {
      id: INSTALLATION,
      login: "denizlg24",
      type: "User",
      selection: "all",
      suspendedAt: null,
      repos: [repo("app"), repo("paused"), trunk, branchless],
    },
  ]);
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: "by-commit",
    github,
  });

  let app = "";
  let twin = "";

  beforeAll(async () => {
    await host.setUp();
    app = await host.createSite("app", { name: "app" });
    twin = await host.createSite("twin", { name: "app" });
    await host.createSite("paused", { name: "paused" });
    await host.createSite("trunk", {
      name: "trunk",
      productionBranch: "trunk",
    });
    await host.createSite("branchless", { name: "branchless" });
    await host.createSite("stranger", { owner: "stranger", name: "app" });
  });

  beforeEach(async () => {
    await host.setHistory(app, []);
    await host.setHistory(twin, []);
  });

  afterEach(() => {
    github.failures.clear();
    github.unreachable.clear();
  });

  afterAll(async () => {
    await host.tearDown();
  });

  function post(site: string, body: Record<string, unknown>) {
    return host.call(`${host.siteId(site)}/deploy`, { method: "POST", body });
  }

  async function deploy(site: string, body: Record<string, unknown>) {
    const response = await post(site, body);
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    return deploySiteResponseSchema.parse(JSON.parse(text));
  }

  async function deploymentOf(targetId: string, id: string) {
    const row = (await host.deploymentsOf(targetId)).find(
      (entry) => entry.id === id,
    );
    if (row === undefined) throw new Error(`no deployment ${id}`);
    return row;
  }

  /** Check runs and deployments created on GitHub so far. */
  function announcements(): number {
    return github.requests.filter(
      ({ method, path }) =>
        method === "POST" && /\/(check-runs|deployments)$/.test(path),
    ).length;
  }

  /** The request answers `expected` and leaves the site's history untouched. */
  async function expectRefused(
    site: string,
    body: Record<string, unknown>,
    expected: string,
  ): Promise<void> {
    const { id } = await host.target(site);
    const before = await host.deploymentsOf(id);
    const announced = announcements();
    expect(await errorOf(await post(site, body))).toBe(expected);
    expect(await host.deploymentsOf(id)).toEqual(before);
    expect(announcements()).toBe(announced);
  }

  /** The request returns `id` without a new row or anything new on GitHub. */
  async function expectReused(
    body: Record<string, unknown>,
    id: string | undefined,
  ): Promise<void> {
    if (id === undefined) throw new Error("no seeded deployment");
    const before = await host.deploymentsOf(app);
    const announced = announcements();
    expect(await deploy("app", body)).toEqual({
      deploymentId: id,
      reused: true,
    });
    expect(await host.deploymentsOf(app)).toEqual(before);
    expect(announcements()).toBe(announced);
  }

  /** The request queues a production deployment that did not exist before. */
  async function expectQueued(
    body: Record<string, unknown>,
    sha: string,
  ): Promise<void> {
    const before = (await host.deploymentsOf(app)).map((row) => row.id);
    const { deploymentId, reused } = await deploy("app", body);
    expect(reused).toBe(false);
    expect(before).not.toContain(deploymentId);
    expect(await host.deploymentsOf(app)).toHaveLength(before.length + 1);
    const row = await deploymentOf(app, deploymentId);
    expect([row.kind, row.status, row.gitSha]).toEqual([
      "production",
      "queued",
      sha,
    ]);
  }

  describe("what a commit deploys", () => {
    const placements: [string, string][] = [
      ["the production branch head", HEAD],
      ["an ancestor of the head", OLD],
      ["the repository's first commit", ROOT],
    ];
    test.each(placements)(
      "%s deploys to production as a manual run",
      async (_label, sha) => {
        const { deploymentId, reused } = await deploy("app", { sha });
        expect(reused).toBe(false);
        const row = await deploymentOf(app, deploymentId);
        expect({
          kind: row.kind,
          environmentId: row.environmentId,
          gitRef: row.gitRef,
          gitSha: row.gitSha,
          triggeredBy: row.triggeredBy,
          status: row.status,
        }).toEqual({
          kind: "production",
          environmentId: null,
          gitRef: "main",
          gitSha: sha,
          triggeredBy: "manual",
          status: "queued",
        });
      },
    );

    test("a commit that also heads a branch with its own environment still goes to production", async () => {
      await host.addEnvironment(app, "staging", "merged");
      const { deploymentId } = await deploy("app", { sha: OLD });
      const row = await deploymentOf(app, deploymentId);
      expect([row.kind, row.environmentId, row.gitRef]).toEqual([
        "production",
        null,
        "main",
      ]);
    });

    test("the site's own production branch decides, not the name main", async () => {
      const { deploymentId } = await deploy("trunk", { sha: OLD });
      const row = await deploymentOf(
        (await host.target("trunk")).id,
        deploymentId,
      );
      expect([row.kind, row.gitRef, row.gitSha]).toEqual([
        "production",
        "trunk",
        OLD,
      ]);
      // HEAD is on `main` here, one past `trunk`.
      await expectRefused(
        "trunk",
        { sha: HEAD },
        "400 SHA_NOT_ON_PRODUCTION_BRANCH",
      );
    });

    test.each([
      ["autoDeploy is off", { autoDeploy: false }],
      [
        "production is deployed by a pipeline",
        { productionTrigger: "pipeline" },
      ],
      ["both are set", { autoDeploy: false, productionTrigger: "pipeline" }],
    ])("it deploys when %s", async (_label, properties) => {
      const name = `off-${crypto.randomUUID().slice(0, 8)}`;
      const id = await host.createSite(name, { name: "app" }, properties);
      await host.setHistory(id, []);
      const { deploymentId, reused } = await deploy(name, { sha: OLD });
      expect(reused).toBe(false);
      const row = await deploymentOf(id, deploymentId);
      expect([row.kind, row.gitSha, row.triggeredBy]).toEqual([
        "production",
        OLD,
        "manual",
      ]);
    });

    test("an upper case sha is the same commit, stored in lower case", async () => {
      const { deploymentId } = await deploy("app", { sha: OLD.toUpperCase() });
      expect((await deploymentOf(app, deploymentId)).gitSha).toBe(OLD);
    });
  });

  describe("without a sha", () => {
    test.each([
      ["nothing", {}],
      ["reuseLive", { reuseLive: true }],
      ["force", { force: true }],
      ["the production branch and reuseLive", { ref: "main", reuseLive: true }],
    ])(
      "with %s it queues the head even while that commit is in flight and live",
      async (_label, body) => {
        await host.setHistory(app, [
          { status: "ready", sha: HEAD, at: 0 },
          { status: "building", sha: HEAD, at: 10 },
        ]);
        await expectQueued(body, HEAD);
      },
    );

    test("a ref that is a commit stays a preview", async () => {
      const { deploymentId, reused } = await deploy("app", { ref: OLD });
      expect(reused).toBe(false);
      expect((await deploymentOf(app, deploymentId)).kind).toBe("preview");
    });
  });

  describe("refused input", () => {
    test.each([
      ["39 characters", OLD.slice(1)],
      ["41 characters", `${OLD}0`],
      ["an abbreviated commit", OLD.slice(0, 7)],
      ["40 characters that are not hex", "g".repeat(40)],
      ["an empty string", ""],
      ["a branch name", "main"],
      ["surrounding whitespace", ` ${OLD} `],
      ["a trailing newline", `${OLD}\n`],
    ])("%s is a 400 that queues nothing", async (_label, sha) => {
      const response = await post("app", { sha });
      expect(response.status).toBe(400);
      expect(await host.deploymentsOf(app)).toEqual([]);
    });

    test.each([
      ["another branch", "side"],
      ["the production branch", "main"],
      ["the same commit", OLD],
    ])("sha together with %s as ref is a 400", async (_label, ref) => {
      const response = await post("app", { sha: OLD, ref });
      expect(response.status).toBe(400);
      expect(await host.deploymentsOf(app)).toEqual([]);
    });

    test("an unknown site is 404 SITE_NOT_FOUND", async () => {
      expect(await errorOf(await post("never-created", { sha: OLD }))).toBe(
        "404 SITE_NOT_FOUND",
      );
    });
  });

  describe("refused deployments", () => {
    const commitPath = `/repos/denizlg24/app/commits/${OLD}`;
    const branchPath = "/repos/denizlg24/app/branches/main";
    const comparePath = `/repos/denizlg24/app/compare/${HEAD}...${OLD}`;

    test("a paused site is 409 TARGET_PAUSED", async () => {
      const { id } = await host.target("paused");
      await host.db
        .update(deployTargets)
        .set({ pausedAt: new Date() })
        .where(eq(deployTargets.id, id));
      await expectRefused("paused", { sha: HEAD }, "409 TARGET_PAUSED");
      await expectRefused(
        "paused",
        { sha: HEAD, force: true },
        "409 TARGET_PAUSED",
      );
    });

    test("a site with no GitHub installation is 409 GITHUB_NOT_CONNECTED", async () => {
      expect((await host.target("stranger")).githubInstallationId).toBeNull();
      await expectRefused(
        "stranger",
        { sha: HEAD },
        "409 GITHUB_NOT_CONNECTED",
      );
    });

    test("a host with no GitHub App is 409 GITHUB_NOT_CONNECTED", async () => {
      const response = await host.call(
        `${host.siteId("app")}/deploy`,
        { method: "POST", body: { sha: HEAD } },
        host.githubless,
      );
      expect(await errorOf(response)).toBe("409 GITHUB_NOT_CONNECTED");
      expect(await host.deploymentsOf(app)).toEqual([]);
    });

    test("a host with no deploy agent is 503 DEPLOY_AGENT_NOT_CONFIGURED", async () => {
      const response = await host.call(
        `${host.siteId("app")}/deploy`,
        { method: "POST", body: { sha: HEAD } },
        host.agentless,
      );
      expect(await errorOf(response)).toBe("503 DEPLOY_AGENT_NOT_CONFIGURED");
      expect(await host.deploymentsOf(app)).toEqual([]);
    });

    test("a commit the repository does not have is 400 GIT_SHA_NOT_FOUND", async () => {
      await expectRefused("app", { sha: UNKNOWN }, "400 GIT_SHA_NOT_FOUND");
    });

    test.each([404, 422])(
      "GitHub answering %d for the commit is 400 GIT_SHA_NOT_FOUND",
      async (status) => {
        github.failures.set(commitPath, status);
        await expectRefused("app", { sha: OLD }, "400 GIT_SHA_NOT_FOUND");
      },
    );

    test("a production branch that is gone is 409 PRODUCTION_BRANCH_NOT_FOUND", async () => {
      delete branchless.branches?.main;
      await expectRefused(
        "branchless",
        { sha: OLD },
        "409 PRODUCTION_BRANCH_NOT_FOUND",
      );
    });

    test.each([
      ["ahead of", NEXT],
      ["diverged from", SIDE],
    ])(
      "a commit %s the production branch is 400 SHA_NOT_ON_PRODUCTION_BRANCH, forced or not",
      async (_label, sha) => {
        await expectRefused("app", { sha }, "400 SHA_NOT_ON_PRODUCTION_BRANCH");
        await expectRefused(
          "app",
          { sha, force: true },
          "400 SHA_NOT_ON_PRODUCTION_BRANCH",
        );
      },
    );

    const reads: [string, string][] = [
      ["the commit", commitPath],
      ["the production branch", branchPath],
      ["the comparison", comparePath],
    ];
    for (const [read, path] of reads) {
      test.each([
        [403, 403],
        [429, 429],
        [401, 502],
        [500, 502],
        [503, 502],
      ])(
        `GitHub answering %d for ${read} is %d GITHUB_ERROR`,
        async (upstream, expected) => {
          github.failures.set(path, upstream);
          await expectRefused("app", { sha: OLD }, `${expected} GITHUB_ERROR`);
        },
      );

      test(`GitHub being unreachable for ${read} is 502 GITHUB_ERROR`, async () => {
        github.unreachable.add(path);
        await expectRefused("app", { sha: OLD }, "502 GITHUB_ERROR");
      });
    }
  });

  describe("reusing a deployment in flight", () => {
    test.each(IN_FLIGHT)(
      "a %s production deployment of the commit is returned",
      async (status) => {
        const [id] = await host.setHistory(app, [{ status, sha: OLD, at: 0 }]);
        await expectReused({ sha: OLD }, id);
        await expectReused({ sha: OLD, force: false, reuseLive: false }, id);
        await expectReused({ sha: OLD, reuseLive: true }, id);
        await expectReused({ sha: OLD.toUpperCase() }, id);
      },
    );

    test("the newest of several in flight for the commit is returned", async () => {
      const [, newest] = await host.setHistory(app, [
        { status: "building", sha: OLD, at: 0 },
        { status: "queued", sha: OLD, at: 10 },
      ]);
      await expectReused({ sha: OLD }, newest);
    });

    test("it wins over the live deployment of the same commit", async () => {
      const [, building] = await host.setHistory(app, [
        { status: "ready", sha: OLD, at: 0 },
        { status: "building", sha: OLD, at: 10 },
      ]);
      await expectReused({ sha: OLD, reuseLive: true }, building);
    });

    test("newer runs that are over or not production do not hide it", async () => {
      const environmentId = await host.addEnvironment(app, "qa", "qa");
      const [building] = await host.setHistory(app, [
        { status: "building", sha: OLD, at: 0 },
        { status: "failed", sha: HEAD, at: 10 },
        { status: "queued", kind: "preview", ref: "side", sha: SIDE, at: 20 },
        {
          status: "queued",
          kind: "environment",
          environmentId,
          ref: "qa",
          sha: HEAD,
          at: 30,
        },
      ]);
      await expectReused({ sha: OLD }, building);
    });

    test("a newer one for another commit means a new deployment, whatever older one matches", async () => {
      await host.setHistory(app, [
        { status: "building", sha: OLD, at: 0 },
        { status: "queued", sha: HEAD, at: 10 },
      ]);
      await expectQueued({ sha: OLD }, OLD);
    });

    test("one for another commit means a new deployment even when the live one matches", async () => {
      await host.setHistory(app, [
        { status: "ready", sha: OLD, at: 0 },
        { status: "deploying", sha: HEAD, at: 10 },
      ]);
      await expectQueued({ sha: OLD, reuseLive: true }, OLD);
    });

    test("another site's deployment of the commit is not reused", async () => {
      await host.setHistory(twin, [{ status: "building", sha: OLD, at: 0 }]);
      await expectQueued({ sha: OLD, reuseLive: true }, OLD);
    });

    test("repeating a request returns the deployment the first one queued", async () => {
      const first = await deploy("app", { sha: OLD });
      expect(first.reused).toBe(false);
      await expectReused({ sha: OLD }, first.deploymentId);
    });
  });

  describe("reusing the live deployment", () => {
    test("reuseLive returns it when it has the commit", async () => {
      const [live] = await host.setHistory(app, [
        { status: "ready", sha: OLD, at: 0 },
      ]);
      await expectReused({ sha: OLD, reuseLive: true }, live);
    });

    test.each([
      ["omitted", { sha: OLD }],
      ["false", { sha: OLD, reuseLive: false }],
    ])("reuseLive %s deploys again", async (_label, body) => {
      await host.setHistory(app, [{ status: "ready", sha: OLD, at: 0 }]);
      await expectQueued(body, OLD);
    });

    test("a live deployment of another commit is not reused, nor is what it replaced", async () => {
      await host.setHistory(app, [
        { status: "superseded", sha: OLD, at: 0, readyAt: 5 },
        { status: "ready", sha: HEAD, at: 10 },
      ]);
      await expectQueued({ sha: OLD, reuseLive: true }, OLD);
    });

    test("only the latest ready production deployment counts as live", async () => {
      await host.setHistory(app, [
        { status: "ready", sha: OLD, at: 0 },
        { status: "ready", sha: HEAD, at: 10 },
      ]);
      await expectQueued({ sha: OLD, reuseLive: true }, OLD);
    });

    test("newer runs that ended without serving do not hide it", async () => {
      const [live] = await host.setHistory(app, [
        { status: "ready", sha: OLD, at: 0 },
        ...ENDED.map((status, index) => ({
          status,
          sha: HEAD,
          at: 10 + index,
        })),
      ]);
      await expectReused({ sha: OLD, reuseLive: true }, live);
    });
  });

  describe("never reused", () => {
    test.each(ENDED)("a %s deployment of the commit", async (status) => {
      await host.setHistory(app, [{ status, sha: OLD, at: 0 }]);
      await expectQueued({ sha: OLD, reuseLive: true }, OLD);
    });

    test.each([...IN_FLIGHT, "ready" as const])(
      "a %s preview or environment deployment of the commit",
      async (status) => {
        const environmentId = await host.addEnvironment(
          app,
          `never-${status}`,
          `never-${status}`,
        );
        await host.setHistory(app, [
          { status, kind: "preview", ref: "merged", sha: OLD, at: 0 },
          {
            status,
            kind: "environment",
            environmentId,
            ref: `never-${status}`,
            sha: OLD,
            at: 10,
          },
        ]);
        await expectQueued({ sha: OLD, reuseLive: true }, OLD);
      },
    );
  });

  describe("force", () => {
    test.each([...IN_FLIGHT, "ready" as const])(
      "queues a new deployment beside a %s one of the commit",
      async (status) => {
        await host.setHistory(app, [{ status, sha: OLD, at: 0 }]);
        await expectQueued({ sha: OLD, force: true, reuseLive: true }, OLD);
      },
    );
  });

  describe("at the same time", () => {
    const REQUESTS = 12;

    async function race(body: Record<string, unknown>) {
      return await Promise.all(
        Array.from({ length: REQUESTS }, () => deploy("app", body)),
      );
    }

    test("identical requests queue one deployment and all return it", async () => {
      const announced = announcements();
      const answers = await race({ sha: OLD });
      const rows = await host.deploymentsOf(app);
      expect(rows).toHaveLength(1);
      expect(new Set(answers.map((answer) => answer.deploymentId))).toEqual(
        new Set(rows.map((row) => row.id)),
      );
      expect(answers.filter((answer) => !answer.reused)).toHaveLength(1);
      // One check run and one deployment, for the one row.
      expect(announcements()).toBe(announced + 2);
    });

    test("identical requests over a live deployment of another commit queue one", async () => {
      const [live] = await host.setHistory(app, [
        { status: "ready", sha: HEAD, at: 0 },
      ]);
      const answers = await race({ sha: OLD, reuseLive: true });
      const queued = (await host.deploymentsOf(app)).filter(
        (row) => row.id !== live,
      );
      expect(queued).toHaveLength(1);
      expect(new Set(answers.map((answer) => answer.deploymentId))).toEqual(
        new Set(queued.map((row) => row.id)),
      );
    });

    test("forced requests each queue their own", async () => {
      const answers = await race({ sha: OLD, force: true });
      expect(answers.some((answer) => answer.reused)).toBe(false);
      expect(new Set(answers.map((answer) => answer.deploymentId)).size).toBe(
        REQUESTS,
      );
      expect(await host.deploymentsOf(app)).toHaveLength(REQUESTS);
    });
  });

  test("a release: deploy, retry, go live, redeploy, roll back", async () => {
    const seeds = (status: DeploymentStatus, id: string): DeploymentSeed[] => [
      { id, status, sha: HEAD, at: 100 },
    ];
    const queued = await deploy("app", { sha: HEAD, reuseLive: true });
    expect(queued.reused).toBe(false);
    await expectReused({ sha: HEAD, reuseLive: true }, queued.deploymentId);
    await host.setHistory(app, seeds("ready", queued.deploymentId));
    await expectReused({ sha: HEAD, reuseLive: true }, queued.deploymentId);
    await expectQueued({ sha: OLD, reuseLive: true }, OLD);
    // The rollback is now the newest in flight, so the live commit is not enough.
    await expectQueued({ sha: HEAD, reuseLive: true }, HEAD);
  });

  test("every deployment status is covered as in flight, live or ended", () => {
    expect([...IN_FLIGHT, "ready", ...ENDED].sort()).toEqual(
      [...DEPLOYMENT_STATUSES].sort(),
    );
  });

  test("the fake GitHub answered every request the API made", () => {
    expect(github.unmatched).toEqual([]);
  });
});
