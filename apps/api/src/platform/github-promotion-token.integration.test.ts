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
  projects,
} from "@repo/cloud-core/db/schema";
import {
  deploySiteResponseSchema,
  formatResourceId,
  githubTokenResponseSchema,
} from "@repo/schemas/platform";
import { eq } from "drizzle-orm";

import {
  type Credential,
  githubActionsHarness,
  outcome,
  pushClaims,
  releaseClaims,
  SHA_MAIN,
  sign,
} from "./github-actions.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy, vault and tfstate tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const S = formatResourceId({
  group: "macros",
  type: "Deniz.Web/sites",
  names: ["macros"],
});
const SHA_OLD = "e".repeat(40);
const HASH = "d".repeat(64);

describeDb("promoting with a CI token", () => {
  const h = githubActionsHarness(DATABASE_URL);
  let targetId = "";
  let environmentId = "";

  const send = (as: Credential, body: object) =>
    h.call(`${S}/deploy`, { method: "POST", body, as });
  const count = async () =>
    (await h.db.select({ id: deployments.id }).from(deployments)).length;

  /** An apply token of a run whose release approval names `SHA_MAIN`. */
  async function released(run: string): Promise<Credential> {
    const approval = await h.approve({
      token: await sign(releaseClaims(run)),
      plans: [{ workspace: "macros", commitSha: SHA_MAIN, digest: HASH }],
    });
    if (!approval.ok) throw new Error(await outcome(approval));
    const response = await h.exchange({
      token: await sign(pushClaims({ run_id: run })),
      profile: "apply",
      workspace: "macros",
    });
    if (!response.ok) throw new Error(await outcome(response));
    const { accessToken } = githubTokenResponseSchema.parse(
      await response.json(),
    );
    return { kind: "ci", token: accessToken };
  }

  beforeAll(async () => {
    await h.reset();
    for (const repo of h.github.installations.flatMap(({ repos }) => repos))
      repo.commits = { [SHA_MAIN]: [SHA_OLD], [SHA_OLD]: [] };
    await h.ownerWrite("/resourceGroups/macros", {});
    await h.db
      .insert(projects)
      .values({ name: "macros", slug: "macros", ownerId: h.ownerId() });
    await h.ownerWrite(S, {
      properties: {
        projectSlug: "macros",
        repository: { owner: "denizlg24", name: "denizlg24.com" },
      },
    });
    await h.ownerWrite(`${S}/environments/dev`, {});
    const [row] = await h.db
      .select()
      .from(deployEnvironments)
      .where(eq(deployEnvironments.name, "dev"));
    if (row === undefined) throw new Error("no environment");
    ({ id: environmentId, targetId } = row);
  });

  beforeEach(async () => {
    await h.db.delete(deployments);
    for (const sha of [SHA_MAIN, SHA_OLD]) {
      const [run] = await h.db
        .insert(deployments)
        .values({
          targetId,
          environmentId,
          kind: "environment",
          status: "ready",
          gitRef: "main",
          gitSha: sha,
          hostname: `dev-${sha.slice(0, 8)}.forge.test`,
          memoryReservationMb: 256,
          memoryCeilingMb: 1_024,
          triggeredBy: "manual",
          readyAt: new Date(),
        })
        .returning({ id: deployments.id });
      if (run === undefined) throw new Error("no deployment");
      await h.db.insert(deploymentImages).values({
        deploymentId: run.id,
        record: {
          imageId: `sha256:${HASH}`,
          builder: "dockerfile",
          args: [],
          inputs: HASH,
        },
      });
    }
  });

  afterAll(async () => {
    await h.close();
  });

  for (const [label, holder] of [
    [
      "the workspace's own environment",
      async () => (await h.mint("apply", "macros")).as,
    ],
    ["a release approval", () => released("8100001")],
  ] as const) {
    test(`an apply token from ${label} may`, async () => {
      const response = await send(await holder(), {
        sha: SHA_MAIN,
        promoteFrom: "dev",
      });
      expect(await outcome(response.clone())).toBe("200");
      const { deploymentId } = deploySiteResponseSchema.parse(
        await response.json(),
      );
      const [row] = await h.db
        .select()
        .from(deployments)
        .where(eq(deployments.id, deploymentId));
      expect(row?.kind).toBe("production");
      expect(row?.buildSpec?.promote?.record.inputs).toBe(HASH);
    });
  }

  test("a release approval does not promote another commit", async () => {
    const as = await released("8100002");
    const before = await count();
    expect(
      await outcome(await send(as, { sha: SHA_OLD, promoteFrom: "dev" })),
    ).toBe("403 DEPLOY_NOT_APPROVED");
    expect(await count()).toBe(before);
  });

  test("a dev token may not, whatever else it sends", async () => {
    const { as } = await h.mint("dev", "macros");
    const before = await count();
    expect(
      await outcome(await send(as, { sha: SHA_MAIN, promoteFrom: "dev" })),
    ).toStartWith("403 ");
    expect(
      await outcome(
        await send(as, {
          sha: SHA_MAIN,
          promoteFrom: "dev",
          environment: "dev",
        }),
      ),
    ).toMatch(/^(400|403) /);
    expect(await count()).toBe(before);
  });
});
