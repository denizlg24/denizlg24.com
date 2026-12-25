import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  deployBranchRules,
  deployEnvironments,
  deployments,
} from "@repo/cloud-core/db/schema";
import {
  deploySiteResponseSchema,
  type SiteEnvironment,
  siteEnvironmentSchema,
} from "@repo/schemas/platform";
import { and, eq } from "drizzle-orm";

import {
  createDeployHost,
  errorOf,
  INSTALLATION,
} from "./deploy-host.test-support";
import { FakeGithub } from "./fake-github.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * see `createDeployHost` for what is truncated and which boundaries are faked.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

/** OLD - HEAD on main; SIDE branches off OLD. */
const OLD = "1b".repeat(20);
const HEAD = "2c".repeat(20);
const SIDE = "3d".repeat(20);

const TREE = {
  "": ["package.json", "bun.lock"],
  "package.json": JSON.stringify({
    scripts: { build: "vite build" },
    dependencies: { vite: "5.0.0" },
  }),
  "bun.lock": "{}",
};

const NOT_FOUND = "404 ENVIRONMENT_NOT_FOUND";
const NOT_ISOLATED = "409 ENVIRONMENT_NOT_ISOLATED";

describeDb("a site's environments through /platform/v1", () => {
  const github = new FakeGithub([
    {
      id: INSTALLATION,
      login: "denizlg24",
      type: "User",
      selection: "all",
      suspendedAt: null,
      repos: [
        {
          owner: "denizlg24",
          name: "app",
          pushedAt: "2026-12-01T00:00:00Z",
          branches: { main: HEAD, side: SIDE, dev: SIDE },
          trees: { main: TREE, side: TREE, dev: TREE },
          commits: { [HEAD]: [OLD], [SIDE]: [OLD], [OLD]: [] },
        },
      ],
    },
  ]);
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: "site-slots",
    github,
  });
  let app = "";

  const path = (name: string, site = "app") =>
    `${host.siteId(site)}/environments/${name}`;

  const put = (name: string, body: unknown = {}, site = "app") =>
    host.call(path(name, site), { method: "PUT", body });

  async function read(name: string): Promise<SiteEnvironment> {
    const response = await host.call(path(name));
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    return siteEnvironmentSchema.strict().parse(JSON.parse(text));
  }

  async function saved(
    name: string,
    body: Record<string, number | null> = {},
  ): Promise<SiteEnvironment> {
    const response = await put(name, body);
    const text = await response.text();
    expect(response.ok ? "ok" : `${response.status} ${text}`).toBe("ok");
    return siteEnvironmentSchema.strict().parse(JSON.parse(text));
  }

  async function row(name: string) {
    const [found] = await host.db
      .select()
      .from(deployEnvironments)
      .where(
        and(
          eq(deployEnvironments.targetId, app),
          eq(deployEnvironments.name, name),
        ),
      );
    return found;
  }

  async function idOf(name: string): Promise<string> {
    const found = await row(name);
    if (found === undefined) throw new Error(`no environment ${name}`);
    return found.id;
  }

  beforeAll(async () => {
    await host.setUp();
    app = await host.createSite("app", { name: "app" });
    // Routed by a branch rule, as Forge creates them.
    await host.addEnvironment(app, "staging", "side");
  });

  beforeEach(async () => {
    // Every site's, so that a claim can only answer this test's run.
    await host.db.delete(deployments);
  });

  afterEach(async () => {
    await host.db
      .delete(deployEnvironments)
      .where(
        and(
          eq(deployEnvironments.targetId, app),
          eq(deployEnvironments.isolated, true),
        ),
      );
  });

  afterAll(async () => {
    await host.tearDown();
  });

  describe("PUT", () => {
    test("creates an isolated environment with its own address", async () => {
      const created = await saved("dev", {
        memoryReservationMb: 256,
        memoryLimitMb: 512,
      });
      expect(created).toEqual({
        name: "dev",
        hostname: created.hostname,
        url: `https://${created.hostname}`,
        isolated: true,
        memoryReservationMb: 256,
        memoryLimitMb: 512,
        paused: false,
      });
      expect(created.hostname).toEndWith(".denizlg24.com");
      expect(await read("dev")).toEqual(created);
    });

    test("omitted memory is null", async () => {
      expect(await saved("dev")).toMatchObject({
        memoryReservationMb: null,
        memoryLimitMb: null,
      });
      expect(await saved("qa", { memoryLimitMb: 700 })).toMatchObject({
        memoryReservationMb: null,
        memoryLimitMb: 700,
      });
    });

    test("a second one changes memory and keeps the hostname", async () => {
      const first = await saved("dev", {
        memoryReservationMb: 256,
        memoryLimitMb: 512,
      });
      const id = await idOf("dev");
      expect(await saved("dev", { memoryReservationMb: 300 })).toEqual({
        ...first,
        memoryReservationMb: 300,
        memoryLimitMb: null,
      });
      expect(await idOf("dev")).toBe(id);
      expect(await saved("dev")).toEqual({
        ...first,
        memoryReservationMb: null,
        memoryLimitMb: null,
      });
    });

    test("no branch deploys to it, not even one of its name", async () => {
      await saved("dev");
      expect(
        await host.db
          .select()
          .from(deployBranchRules)
          .where(eq(deployBranchRules.environmentId, await idOf("dev"))),
      ).toEqual([]);
      const response = await host.call(`${host.siteId("app")}/deploy`, {
        method: "POST",
        body: { ref: "dev" },
      });
      expect(response.status).toBe(200);
      expect((await host.deploymentsOf(app)).map(({ kind }) => kind)).toEqual([
        "preview",
      ]);
    });

    for (const [label, body] of [
      [
        "a limit equal to the reservation",
        { memoryReservationMb: 256, memoryLimitMb: 256 },
      ],
      ["64 MB", { memoryReservationMb: 64, memoryLimitMb: 64 }],
      ["32768 MB", { memoryReservationMb: 32_768, memoryLimitMb: 32_768 }],
    ] as const) {
      test(`takes ${label}`, async () => {
        expect(await saved("dev", body)).toMatchObject(body);
      });
    }

    for (const [label, body] of [
      [
        "a limit below the reservation",
        { memoryReservationMb: 256, memoryLimitMb: 255 },
      ],
      ["63 MB", { memoryReservationMb: 63 }],
      ["32769 MB", { memoryLimitMb: 32_769 }],
      ["half a megabyte", { memoryReservationMb: 256.5 }],
      ["memory as text", { memoryReservationMb: "256" }],
      ["an unknown key", { memoryReservationMb: 256, isolated: false }],
      ["a branch", { branch: "main" }],
    ] as const) {
      test(`${label} is 400 and creates nothing`, async () => {
        const response = await put("dev", body);
        expect(response.status).toBe(400);
        expect(await row("dev")).toBeUndefined();
      });
    }

    test("a refused change leaves the environment as it was", async () => {
      const before = await saved("dev", { memoryReservationMb: 256 });
      expect((await put("dev", { memoryReservationMb: 1 })).status).toBe(400);
      expect(await read("dev")).toEqual(before);
    });

    for (const name of [
      "production",
      "prod",
      "preview",
      "previews",
      "Dev",
      "-dev",
      "de_v",
      "d".repeat(33),
    ]) {
      test(`the name ${name} is 400`, async () => {
        expect((await put(name)).status).toBe(400);
        expect(await row(name)).toBeUndefined();
      });
    }

    test("a 32 character name is allowed", async () => {
      const name = "d".repeat(32);
      expect((await saved(name)).name).toBe(name);
    });

    test("two sites may use one name, each with its own address", async () => {
      await host.createSite("twin", { name: "app" });
      const first = await saved("dev");
      const response = await put("dev", {}, "twin");
      expect(response.ok).toBe(true);
      const second = siteEnvironmentSchema.parse(await response.json());
      expect(second.hostname).not.toBe(first.hostname);
    });

    test("a site that does not exist is 404", async () => {
      expect((await put("dev", {}, "nowhere")).status).toBe(404);
    });
  });

  describe("an environment that was created in Forge", () => {
    test("is shown as not isolated", async () => {
      expect(await read("staging")).toMatchObject({
        name: "staging",
        isolated: false,
      });
    });

    test("is not changed by a PUT", async () => {
      const before = await row("staging");
      expect(
        await errorOf(await put("staging", { memoryReservationMb: 256 })),
      ).toBe(NOT_ISOLATED);
      expect(await row("staging")).toEqual(before);
    });

    test("is not removed by a DELETE", async () => {
      const before = await row("staging");
      expect(
        await errorOf(await host.call(path("staging"), { method: "DELETE" })),
      ).toBe(NOT_ISOLATED);
      expect(await row("staging")).toEqual(before);
    });
  });

  test("one that does not exist is 404 to read and to delete", async () => {
    for (const method of ["GET", "DELETE"])
      expect(await errorOf(await host.call(path("nope"), { method }))).toBe(
        NOT_FOUND,
      );
  });

  describe("DELETE", () => {
    test("stops it, removes it and answers what it was", async () => {
      const before = await saved("dev", { memoryReservationMb: 256 });
      const [running] = await host.setHistory(app, [
        {
          status: "ready",
          sha: HEAD,
          at: 0,
          kind: "environment",
          environmentId: await idOf("dev"),
        },
      ]);
      if (running === undefined) throw new Error("no deployment");
      const calls = host.agentCalls.length;
      const response = await host.call(path("dev"), { method: "DELETE" });
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("200 ");
      expect(siteEnvironmentSchema.strict().parse(JSON.parse(text))).toEqual(
        before,
      );
      expect(host.agentCalls.slice(calls).join("\n")).toContain(running);
      expect(await errorOf(await host.call(path("dev")))).toBe(NOT_FOUND);
    });

    test("leaves production and the other environments alone", async () => {
      await saved("dev");
      await saved("qa");
      const [production] = await host.setHistory(app, [
        { status: "ready", sha: HEAD, at: 0 },
        {
          status: "ready",
          sha: HEAD,
          at: 1,
          kind: "environment",
          environmentId: await idOf("qa"),
        },
        {
          status: "ready",
          sha: HEAD,
          at: 2,
          kind: "environment",
          environmentId: await idOf("dev"),
        },
      ]);
      if (production === undefined) throw new Error("no deployment");
      const kept = (await host.deploymentsOf(app)).slice(0, 2);
      const calls = host.agentCalls.length;
      expect((await host.call(path("dev"), { method: "DELETE" })).status).toBe(
        200,
      );
      const history = await host.deploymentsOf(app);
      for (const run of kept) expect(history).toContainEqual(run);
      const said = host.agentCalls.slice(calls).join("\n");
      for (const run of kept) expect(said).not.toContain(run.id);
      expect(await row("qa")).toBeDefined();
    });

    test("without a deploy agent is 503 and removes nothing", async () => {
      const before = await saved("dev");
      const response = await host.call(
        path("dev"),
        { method: "DELETE" },
        host.agentless,
      );
      expect(response.status).toBe(503);
      expect(await read("dev")).toEqual(before);
    });

    test("creating it again gives a new environment", async () => {
      await saved("dev", { memoryReservationMb: 256 });
      const id = await idOf("dev");
      await host.call(path("dev"), { method: "DELETE" });
      expect(await saved("dev")).toMatchObject({ memoryReservationMb: null });
      expect(await idOf("dev")).not.toBe(id);
    });
  });

  describe("deploying into one", () => {
    const post = (body: Record<string, unknown>) =>
      host.call(`${host.siteId("app")}/deploy`, { method: "POST", body });

    async function deploy(body: Record<string, unknown>) {
      const response = await post(body);
      const text = await response.text();
      expect(`${response.status} ${text}`).toStartWith("200 ");
      return deploySiteResponseSchema.parse(JSON.parse(text));
    }

    async function run(id: string) {
      const found = (await host.deploymentsOf(app)).find(
        (entry) => entry.id === id,
      );
      if (found === undefined) throw new Error(`no deployment ${id}`);
      return found;
    }

    beforeEach(async () => {
      await saved("dev", { memoryReservationMb: 300, memoryLimitMb: 900 });
    });

    test("queues a run of kind environment with its memory", async () => {
      const { deploymentId, reused } = await deploy({
        sha: OLD,
        environment: "dev",
      });
      expect(reused).toBe(false);
      expect(await run(deploymentId)).toMatchObject({
        kind: "environment",
        environmentId: await idOf("dev"),
        gitSha: OLD,
        status: "queued",
        memoryReservationMb: 300,
        memoryCeilingMb: 900,
      });
    });

    for (const [label, body, expected] of [
      ["no sha", { environment: "dev" }, "400 INVALID_INPUT"],
      ["a ref", { ref: "main", environment: "dev" }, "400 INVALID_INPUT"],
      ["an unknown environment", { sha: HEAD, environment: "qa" }, NOT_FOUND],
      [
        "one that is not isolated",
        { sha: HEAD, environment: "staging" },
        NOT_ISOLATED,
      ],
      [
        "a commit off the production branch",
        { sha: SIDE, environment: "dev" },
        "400 SHA_NOT_ON_PRODUCTION_BRANCH",
      ],
    ] as const) {
      test(`with ${label} is refused and queues nothing`, async () => {
        expect(await errorOf(await post(body))).toBe(expected);
        expect(await host.deploymentsOf(app)).toEqual([]);
      });
    }

    test("asking twice for a commit reuses the run, force starts another", async () => {
      const first = await deploy({ sha: HEAD, environment: "dev" });
      expect(await deploy({ sha: HEAD, environment: "dev" })).toEqual({
        deploymentId: first.deploymentId,
        reused: true,
      });
      const forced = await deploy({
        sha: HEAD,
        environment: "dev",
        force: true,
      });
      expect(forced.reused).toBe(false);
      expect(forced.deploymentId).not.toBe(first.deploymentId);
      expect((await run(forced.deploymentId)).kind).toBe("environment");
    });

    for (const [label, flags, status] of [
      ["in flight", {}, "building"],
      ["live, with reuseLive", { reuseLive: true }, "ready"],
    ] as const) {
      test(`production's run ${label} is never the environment's, nor the reverse`, async () => {
        const seed = { status, sha: HEAD, at: 0 };
        const [production] = await host.setHistory(app, [seed]);
        const into = await deploy({
          sha: HEAD,
          environment: "dev",
          ...flags,
        });
        expect(into.reused).toBe(false);
        expect(into.deploymentId).not.toBe(production);

        const [environment] = await host.setHistory(app, [
          {
            ...seed,
            kind: "environment",
            environmentId: await idOf("dev"),
          },
        ]);
        const live = await deploy({ sha: HEAD, ...flags });
        expect(live.reused).toBe(false);
        expect(live.deploymentId).not.toBe(environment);
        expect((await run(live.deploymentId)).kind).toBe("production");
      });
    }

    test("another environment's run is not reused", async () => {
      await saved("qa");
      const first = await deploy({ sha: HEAD, environment: "dev" });
      const second = await deploy({ sha: HEAD, environment: "qa" });
      expect(second.reused).toBe(false);
      expect(second.deploymentId).not.toBe(first.deploymentId);
    });

    test("a run that becomes ready leaves production serving", async () => {
      const [production] = await host.setHistory(app, [
        { status: "ready", sha: OLD, at: 0 },
      ]);
      if (production === undefined) throw new Error("no deployment");
      const before = await run(production);
      const { deploymentId } = await deploy({ sha: HEAD, environment: "dev" });
      const claimed = await host.agentPost("/claim");
      expect(await claimed.text()).toContain(deploymentId);
      const reported = await host.agentPost(
        `/deployments/${deploymentId}/status`,
        { status: "ready", port: 20_001, containerId: "c1" },
      );
      expect(reported.ok).toBe(true);
      expect((await run(deploymentId)).status).toBe("ready");
      expect(await run(production)).toEqual(before);
    });

    test("without an environment still goes to production", async () => {
      const { deploymentId } = await deploy({ sha: HEAD });
      expect(await run(deploymentId)).toMatchObject({
        kind: "production",
        environmentId: null,
      });
    });
  });
});
