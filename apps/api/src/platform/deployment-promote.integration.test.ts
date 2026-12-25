import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { deployEnvironments, deployments } from "@repo/cloud-core/db/schema";
import { and, eq } from "drizzle-orm";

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
const TREE = { "": ["Dockerfile"], Dockerfile: "FROM scratch\n" };

describeDb("promoting a deployment through the owner's deploy API", () => {
  const host = createDeployHost({
    databaseUrl: DATABASE_URL,
    group: "promote-route",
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
            branches: { main: HEAD, side: HEAD },
            trees: { main: TREE, side: TREE },
            commits: { [HEAD]: [OLD], [OLD]: [] },
          },
        ],
      },
    ]),
  });
  let app = "";
  let isolated = "";
  let staging = "";

  const promote = (id: string) =>
    host.forge(`/deployments/${id}/promote`, { method: "POST" });

  /** Production serving OLD, and a later run that is just as ready. */
  async function serving(
    candidate: Pick<DeploymentSeed, "kind" | "environmentId" | "prNumber">,
  ) {
    const [production, source] = await host.setHistory(app, [
      { status: "ready", sha: OLD, at: 0 },
      { status: "ready", sha: HEAD, at: 1, ...candidate },
    ]);
    if (production === undefined || source === undefined)
      throw new Error("no deployments");
    for (const [index, id] of [production, source].entries())
      await host.db
        .update(deployments)
        .set({ containerId: `c${index}`, port: 20_001 + index })
        .where(eq(deployments.id, id));
    host.agentCalls.length = 0;
    return { production, source };
  }

  async function run(id: string) {
    const [row] = await host.db
      .select()
      .from(deployments)
      .where(eq(deployments.id, id));
    if (row === undefined) throw new Error(`no deployment ${id}`);
    return row;
  }

  async function expectPromoted(id: string): Promise<void> {
    const response = await promote(id);
    const text = await response.text();
    expect(`${response.status} ${text}`).toMatch(/^20[02] /);
    expect(await run(id)).toMatchObject({
      kind: "production",
      environmentId: null,
      status: "ready",
      gitSha: HEAD,
    });
    expect(host.agentCalls).not.toEqual([]);
  }

  beforeAll(async () => {
    await host.setUp();
    app = await host.createSite("app", { name: "app" });
    staging = await host.addEnvironment(app, "staging", "side");
    await host.write(`${host.siteId("app")}/environments/dev`, {
      method: "PUT",
      body: {},
    });
    const [dev] = await host.db
      .select({ id: deployEnvironments.id })
      .from(deployEnvironments)
      .where(
        and(
          eq(deployEnvironments.targetId, app),
          eq(deployEnvironments.name, "dev"),
          eq(deployEnvironments.isolated, true),
        ),
      );
    if (dev === undefined) throw new Error("no isolated environment");
    isolated = dev.id;
  });

  beforeEach(() => {
    host.agentCalls.length = 0;
  });

  afterAll(async () => {
    await host.tearDown();
  });

  describe("from an isolated environment", () => {
    test("is refused with 409 ENVIRONMENT_ISOLATED", async () => {
      const { source } = await serving({
        kind: "environment",
        environmentId: isolated,
      });
      expect(await errorOf(await promote(source))).toBe(
        "409 ENVIRONMENT_ISOLATED",
      );
    });

    test("leaves the deployment in its environment", async () => {
      const { source } = await serving({
        kind: "environment",
        environmentId: isolated,
      });
      const before = await run(source);
      await promote(source);
      const after = await run(source);
      expect(after).toMatchObject({
        kind: "environment",
        environmentId: isolated,
      });
      expect(after).toEqual(before);
    });

    test("leaves production serving", async () => {
      const { production, source } = await serving({
        kind: "environment",
        environmentId: isolated,
      });
      const before = await run(production);
      await promote(source);
      const after = await run(production);
      expect(after).toMatchObject({ kind: "production", status: "ready" });
      expect(after).toEqual(before);
    });

    test("sends the agent nothing, so no route changes", async () => {
      const { source } = await serving({
        kind: "environment",
        environmentId: isolated,
      });
      await promote(source);
      expect(host.agentCalls).toEqual([]);
    });
  });

  test("a ready deployment of a branch's environment becomes production", async () => {
    const { source } = await serving({
      kind: "environment",
      environmentId: staging,
    });
    await expectPromoted(source);
  });

  test("a ready preview becomes production", async () => {
    const { source } = await serving({ kind: "preview", prNumber: 7 });
    await expectPromoted(source);
  });
});
