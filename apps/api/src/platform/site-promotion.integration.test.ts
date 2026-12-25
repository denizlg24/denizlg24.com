import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  deployEnvironments,
  deploymentImages,
  deployments,
} from "@repo/cloud-core/db/schema";
import {
  type AgentDeploymentRequest,
  agentClaimResponseSchema,
  type DeploymentBuildRecord,
} from "@repo/schemas/cloud";
import { deploySiteResponseSchema } from "@repo/schemas/platform";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import {
  createDeployHost,
  type DeploymentSeed,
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

const OLD = "1b".repeat(20);
const HEAD = "2c".repeat(20);
const SIDE = "3d".repeat(20);
const TREE = { "": ["Dockerfile"], Dockerfile: "FROM scratch\n" };
const NO_IMAGE = "409 NO_PROMOTABLE_IMAGE";

const hex = (character: string) => character.repeat(64);
const record = (character: string): DeploymentBuildRecord => ({
  imageId: `sha256:${hex(character)}`,
  builder: "dockerfile",
  args: ["COMMIT"],
  inputs: hex(character),
});

describeDb("promoting an environment's image to production", () => {
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: "promotion",
    github: new FakeGithub([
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
            branches: { main: HEAD, side: SIDE },
            trees: { main: TREE, side: TREE },
            commits: { [HEAD]: [OLD], [SIDE]: [OLD], [OLD]: [] },
          },
        ],
      },
    ]),
  });
  let app = "";
  let twin = "";

  const environmentPath = (name: string, site = "app") =>
    `${host.siteId(site)}/environments/${name}`;

  async function environment(name: string, targetId = app): Promise<string> {
    const [row] = await host.db
      .select({ id: deployEnvironments.id })
      .from(deployEnvironments)
      .where(
        and(
          eq(deployEnvironments.targetId, targetId),
          eq(deployEnvironments.name, name),
        ),
      );
    if (row === undefined) throw new Error(`no environment ${name}`);
    return row.id;
  }

  const post = (body: Record<string, unknown>) =>
    host.call(`${host.siteId("app")}/deploy`, { method: "POST", body });
  const promote = { sha: HEAD, promoteFrom: "dev" };

  async function deploy(body: Record<string, unknown>) {
    const response = await post(body);
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    return deploySiteResponseSchema.parse(JSON.parse(text));
  }

  async function claim(): Promise<AgentDeploymentRequest> {
    const response = await host.agentPost("/claim");
    expect(response.status).toBe(200);
    const { deployment } = agentClaimResponseSchema.parse(
      await response.json(),
    );
    if (deployment === null) throw new Error("nothing to claim");
    return deployment;
  }

  async function report(id: string, update: object): Promise<void> {
    const response = await host.agentPost(`/deployments/${id}/status`, update);
    if (!response.ok)
      throw new Error(`${response.status} ${await response.text()}`);
  }

  interface Built extends Partial<DeploymentSeed> {
    environmentName?: string;
    record?: DeploymentBuildRecord;
    /** The archive's digest; none when only the host has the image. */
    archived?: string;
  }

  /** Seeds the site's history with runs of `dev` that were built from HEAD. */
  async function built(...runs: Built[]): Promise<string[]> {
    const seeds: DeploymentSeed[] = [];
    for (const [index, { environmentName, ...run }] of runs.entries())
      seeds.push({
        kind: "environment",
        environmentId: await environment(environmentName ?? "dev"),
        status: "ready",
        sha: HEAD,
        at: index,
        ...run,
      });
    const ids = await host.setHistory(app, seeds);
    for (const [index, id] of ids.entries()) {
      const run = runs[index];
      if (run?.record !== undefined)
        await host.db
          .insert(deploymentImages)
          .values({ deploymentId: id, record: run.record });
      if (run?.archived !== undefined)
        await host.db
          .update(deployments)
          .set({
            imageDigest: `sha256:${run.archived}`,
            imageTag: `ghcr.io/denizlg24/forge/app@sha256:${run.archived}`,
          })
          .where(eq(deployments.id, id));
    }
    return ids;
  }

  async function expectRefused(
    body: Record<string, unknown>,
    expected: string,
  ): Promise<void> {
    const before = await host.db.select().from(deployments);
    expect(await errorOf(await post(body))).toBe(expected);
    expect(await host.db.select().from(deployments)).toEqual(before);
  }

  beforeAll(async () => {
    await host.setUp();
    app = await host.createSite("app", { name: "app" });
    twin = await host.createSite("twin", { name: "app" });
    await host.addEnvironment(app, "staging", "side");
  });

  beforeEach(async () => {
    // Every site's, so that a claim can only answer this test's run.
    await host.db.delete(deployments);
    for (const [name, site] of [
      ["dev", "app"],
      ["qa", "app"],
      ["dev", "twin"],
    ] as const)
      await host.write(environmentPath(name, site), {
        method: "PUT",
        body: {},
      });
  });

  afterAll(async () => {
    await host.tearDown();
  });

  test("queues a production run that carries the image", async () => {
    const [source] = await built({ record: record("a"), archived: hex("d") });
    const { deploymentId, reused } = await deploy(promote);
    expect(reused).toBe(false);
    const [row] = await host.db
      .select()
      .from(deployments)
      .where(eq(deployments.id, deploymentId));
    expect(row).toMatchObject({
      kind: "production",
      environmentId: null,
      status: "queued",
      gitSha: HEAD,
    });
    const claimed = await claim();
    expect(claimed.deploymentId).toBe(deploymentId);
    expect(claimed.kind).toBe("production");
    expect(claimed.repository.sha).toBe(HEAD);
    expect(claimed.build.promote).toEqual({
      deploymentId: source ?? "",
      reference: `ghcr.io/denizlg24/forge/app@sha256:${hex("d")}`,
      record: record("a"),
    });
  });

  test("has no reference while only the host has the image", async () => {
    const [source] = await built({ record: record("a") });
    await deploy(promote);
    expect((await claim()).build.promote).toEqual({
      deploymentId: source ?? "",
      reference: null,
      record: record("a"),
    });
  });

  test("takes the image the agent reported for the environment's run", async () => {
    const source = (await deploy({ sha: HEAD, environment: "dev" }))
      .deploymentId;
    expect((await claim()).deploymentId).toBe(source);
    const reported = {
      imageTag: "forge/app:2c2c2c2",
      resolvedBuilder: "dockerfile",
      buildRecord: record("e"),
    };
    await report(source, {
      status: "deploying",
      phase: "starting",
      ...reported,
    });
    await expectRefused(promote, NO_IMAGE);
    await report(source, {
      status: "ready",
      port: 20_002,
      containerId: "c1",
      ...reported,
    });
    const { deploymentId } = await deploy(promote);
    const claimed = await claim();
    expect(claimed.deploymentId).toBe(deploymentId);
    expect(claimed.build.promote).toMatchObject({
      deploymentId: source,
      record: record("e"),
    });
  });

  describe("which image", () => {
    test("is the newest one", async () => {
      const [, newest] = await built(
        { record: record("a") },
        { record: record("b") },
      );
      await deploy(promote);
      expect((await claim()).build.promote).toMatchObject({
        deploymentId: newest,
        record: record("b"),
      });
    });

    test("may be of a run another commit has replaced since", async () => {
      const [source] = await built(
        { record: record("a"), status: "superseded", readyAt: 0 },
        { record: record("b"), sha: OLD },
      );
      await deploy(promote);
      expect((await claim()).build.promote?.deploymentId).toBe(source);
    });

    test("is not that of newer runs which failed, never got ready or have no record", async () => {
      const [source] = await built(
        { record: record("a") },
        { record: record("b"), status: "failed" },
        { record: record("c"), status: "superseded" },
        { status: "ready" },
      );
      await deploy(promote);
      expect((await claim()).build.promote).toMatchObject({
        deploymentId: source,
        record: record("a"),
      });
    });

    const useless: [string, Built[]][] = [
      ["there is no run", []],
      ["the run failed", [{ record: record("a"), status: "failed" }]],
      [
        "the run is still deploying",
        [{ record: record("a"), status: "deploying" }],
      ],
      [
        "the run was superseded before it got ready",
        [{ record: record("a"), status: "superseded" }],
      ],
      ["the run was cancelled", [{ record: record("a"), status: "cancelled" }]],
      ["the run has no recorded image", [{ archived: hex("d") }]],
      ["the run is of another commit", [{ record: record("a"), sha: OLD }]],
      [
        "the run is another environment's",
        [{ record: record("a"), environmentName: "qa" }],
      ],
      [
        "the run is one that is not isolated",
        [{ record: record("a"), environmentName: "staging" }],
      ],
      [
        "the run is a preview",
        [{ record: record("a"), kind: "preview", environmentId: null }],
      ],
      [
        "the run is an ended one of production",
        [
          {
            record: record("a"),
            kind: "production",
            environmentId: null,
            status: "superseded",
            readyAt: 0,
          },
        ],
      ],
    ];
    for (const [label, runs] of useless) {
      test(`is none when ${label}`, async () => {
        await built(...runs);
        await expectRefused(promote, NO_IMAGE);
      });
    }

    test("is none when only another site has one", async () => {
      const [id] = await host.setHistory(twin, [
        {
          kind: "environment",
          environmentId: await environment("dev", twin),
          status: "ready",
          sha: HEAD,
          at: 0,
        },
      ]);
      if (id === undefined) throw new Error("no deployment");
      await host.db
        .insert(deploymentImages)
        .values({ deploymentId: id, record: record("a") });
      await expectRefused(promote, NO_IMAGE);
    });
  });

  describe("a request", () => {
    for (const [label, body, expected] of [
      ["without a sha", { promoteFrom: "dev" }, "400 INVALID_INPUT"],
      ["with a ref", { ref: "main", promoteFrom: "dev" }, "400 INVALID_INPUT"],
      [
        "with an environment",
        { ...promote, environment: "dev" },
        "400 INVALID_INPUT",
      ],
      [
        "from production",
        { ...promote, promoteFrom: "production" },
        "400 INVALID_INPUT",
      ],
      [
        "from an unknown environment",
        { ...promote, promoteFrom: "nope" },
        "404 ENVIRONMENT_NOT_FOUND",
      ],
      [
        "from one that is not isolated",
        { ...promote, promoteFrom: "staging" },
        "409 ENVIRONMENT_NOT_ISOLATED",
      ],
    ] as const) {
      test(`${label} is refused and queues nothing`, async () => {
        await built({ record: record("a") });
        await expectRefused(body, expected);
      });
    }
  });

  describe("a production run that stands for the commit", () => {
    test("is reused while in flight", async () => {
      const [, production] = await built(
        { record: record("a") },
        { kind: "production", environmentId: null, status: "building" },
      );
      expect(await deploy(promote)).toEqual({
        deploymentId: production ?? "",
        reused: true,
      });
    });

    test("is reused when live and the caller asks for that", async () => {
      const [, production] = await built(
        { record: record("a") },
        { kind: "production", environmentId: null },
      );
      expect(await deploy({ ...promote, reuseLive: true })).toEqual({
        deploymentId: production ?? "",
        reused: true,
      });
    });

    test("is not when forced", async () => {
      await built(
        { record: record("a") },
        { kind: "production", environmentId: null },
      );
      expect((await deploy({ ...promote, force: true })).reused).toBe(false);
    });

    test("a second promotion of the commit is the same run", async () => {
      await built({ record: record("a") });
      const first = await deploy(promote);
      expect(await deploy(promote)).toEqual({ ...first, reused: true });
    });
  });

  test("any other run carries no image", async () => {
    await built({ record: record("a") });
    const production = await deploy({ sha: HEAD });
    const claimed = await claim();
    expect(claimed.deploymentId).toBe(production.deploymentId);
    expect(claimed.build.promote ?? null).toBeNull();
  });

  test("deleting the environment does not turn a queued promotion into a build", async () => {
    const [source] = await built({ record: record("a"), archived: hex("d") });
    const { deploymentId } = await deploy(promote);
    expect(
      (await host.call(environmentPath("dev"), { method: "DELETE" })).status,
    ).toBe(200);
    const claimed = await claim();
    expect(claimed.deploymentId).toBe(deploymentId);
    expect(claimed.build.promote).toEqual({
      deploymentId: source ?? "",
      reference: `ghcr.io/denizlg24/forge/app@sha256:${hex("d")}`,
      record: record("a"),
    });
  });

  for (const [action, status] of [
    ["retry", "failed"],
    ["rollback", "superseded"],
  ] as const) {
    test(`a ${action} of a promoted run builds from source`, async () => {
      await built({ record: record("a") });
      const { deploymentId } = await deploy(promote);
      expect((await claim()).build.promote).toBeDefined();
      await host.db
        .update(deployments)
        .set({
          status,
          phase: null,
          readyAt: status === "superseded" ? new Date() : null,
          imageTag: "forge/app:2c2c2c2",
        })
        .where(eq(deployments.id, deploymentId));
      const response = await host.forge(
        `/deployments/${deploymentId}/${action}`,
        { method: "POST", body: {} },
      );
      const text = await response.text();
      expect(response.ok ? "ok" : `${response.status} ${text}`).toBe("ok");
      const claimed = await claim();
      expect(claimed.deploymentId).not.toBe(deploymentId);
      expect(claimed.repository.sha).toBe(HEAD);
      expect(claimed.kind).toBe("production");
      expect(claimed.build.promote ?? null).toBeNull();
    });
  }

  test("the environment's own run is left as it was", async () => {
    const [source] = await built({ record: record("a") });
    const read = async () =>
      z
        .array(z.record(z.string(), z.unknown()))
        .parse(
          (await host.deploymentsOf(app)).filter(({ id }) => id === source),
        );
    const before = await read();
    expect(before).toHaveLength(1);
    const { deploymentId } = await deploy(promote);
    await claim();
    await report(deploymentId, {
      status: "ready",
      port: 20_003,
      containerId: "c2",
      buildRecord: record("a"),
    });
    expect(await read()).toEqual(before);
  });
});
