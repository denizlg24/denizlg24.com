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
  deployments,
  deployTargets,
  projects,
  tfStateLocks,
} from "@repo/cloud-core/db/schema";
import {
  deploySiteResponseSchema,
  formatResourceId,
  githubTokenResponseSchema,
  siteEnvironmentSchema,
} from "@repo/schemas/platform";
import { and, eq } from "drizzle-orm";

import {
  type Credential,
  githubActionsHarness,
  outcome,
  pushClaims,
  releaseClaims,
  SHA_FEATURE,
  SHA_MAIN,
  sign,
} from "./github-actions.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy, vault and tfstate tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const FORBIDDEN = "403 GITHUB_TOKEN_FORBIDDEN";
const NOT_APPROVED = "403 DEPLOY_NOT_APPROVED";
const REFUSED = /^403 /;
/** A body that is not a deploy request at all may be told so instead. */
const REFUSED_OR_INVALID = /^(400|403) /;
/** An ancestor of main's head, so also on the production branch. */
const SHA_OLD = "e".repeat(40);
const DIGEST = "d".repeat(64);

const siteId = (name: string, group = "macros") =>
  formatResourceId({ group, type: "Deniz.Web/sites", names: [name] });
const S = siteId("macros");
const DEV = `${S}/environments/dev`;
const STAGING = `${S}/environments/staging`;
const DEV_STATE = "/tfstate/macros--dev";
const STATE = "/tfstate/macros";
const MEMORY = { memoryReservationMb: 256, memoryLimitMb: 1_024 };

const stateDocument = (serial: number) =>
  `{"version": 4, "serial": ${serial}, "lineage": "6a1f", "outputs": {}, "resources": []}`;

const lockInfo = (id: string) => ({
  ID: id,
  Operation: "OperationTypeApply",
  Info: "",
  Who: "deniz@mac",
  Version: "1.11.0",
  Created: "2026-12-03T10:00:00.000000Z",
  Path: "",
});

describeDb("what the dev and release tokens may do", () => {
  const h = githubActionsHarness(DATABASE_URL);
  const owner: Credential = { kind: "owner" };
  let dev: Credential;
  let plan: Credential;
  let apply: Credential;
  /** From an ungated job of a run approved to deploy `SHA_MAIN`. */
  let released: Credential;

  const send = (
    as: Credential,
    method: string,
    path: string,
    body?: object | string,
  ) => h.call(path, { method, body, as });
  const result = async (...args: Parameters<typeof send>) =>
    outcome(await send(...args));

  async function target(name: string) {
    const [row] = await h.db
      .select()
      .from(deployTargets)
      .where(eq(deployTargets.name, name));
    if (row === undefined) throw new Error(`no target ${name}`);
    return row;
  }

  async function environmentRow(name: string, site = "macros") {
    const [row] = await h.db
      .select()
      .from(deployEnvironments)
      .where(
        and(
          eq(deployEnvironments.targetId, (await target(site)).id),
          eq(deployEnvironments.name, name),
        ),
      );
    return row;
  }

  const countDeployments = async () =>
    (await h.db.select({ id: deployments.id }).from(deployments)).length;

  async function deployed(as: Credential, body: object) {
    const response = await send(as, "POST", `${S}/deploy`, body);
    const text = await response.text();
    expect(`${response.status} ${text}`).toStartWith("200 ");
    const { deploymentId } = deploySiteResponseSchema.parse(JSON.parse(text));
    const [row] = await h.db
      .select()
      .from(deployments)
      .where(eq(deployments.id, deploymentId));
    if (row === undefined) throw new Error("no deployment");
    return row;
  }

  async function expectNotDeployed(
    as: Credential,
    body: object | string,
    expected: string | RegExp,
    site = S,
  ): Promise<void> {
    const before = await countDeployments();
    expect(await result(as, "POST", `${site}/deploy`, body)).toMatch(expected);
    expect(await countDeployments()).toBe(before);
  }

  async function heldLock(workspace: string): Promise<string | null> {
    const [row] = await h.db
      .select({ lockId: tfStateLocks.lockId })
      .from(tfStateLocks)
      .where(eq(tfStateLocks.workspace, workspace));
    return row?.lockId ?? null;
  }

  beforeAll(async () => {
    await h.reset();
    for (const repo of h.github.installations.flatMap(({ repos }) => repos))
      repo.commits = {
        [SHA_MAIN]: [SHA_OLD],
        [SHA_FEATURE]: [SHA_OLD],
        [SHA_OLD]: [],
      };
    // State is encrypted with a key of this vault.
    await h.ownerWrite("/resourceGroups/platform", {});
    await h.ownerWrite(
      "/resourceGroups/platform/providers/Deniz.KeyVault/vaults/platform-kv",
      {},
    );
    for (const group of ["macros", "stockwatcher"]) {
      await h.ownerWrite(`/resourceGroups/${group}`, {});
      await h.db
        .insert(projects)
        .values({ name: group, slug: group, ownerId: h.ownerId() });
    }
    for (const [name, group] of [
      ["macros", "macros"],
      ["macros-admin", "macros"],
      ["stockwatcher", "stockwatcher"],
    ] as const) {
      await h.ownerWrite(siteId(name, group), {
        properties: {
          projectSlug: group,
          repository: { owner: "denizlg24", name: "denizlg24.com" },
        },
      });
      await h.ownerWrite(`${siteId(name, group)}/environments/dev`, MEMORY);
    }
    await h.ownerWrite(STAGING, MEMORY);

    dev = (await h.mint("dev", "macros")).as;
    plan = (await h.mint("plan", "macros")).as;
    apply = (await h.mint("apply", "macros")).as;
    const run = "8000001";
    const approval = await h.approve({
      token: await sign(releaseClaims(run)),
      plans: [{ workspace: "macros", commitSha: SHA_MAIN, digest: DIGEST }],
    });
    if (!approval.ok) throw new Error(await outcome(approval));
    const exchanged = await h.exchange({
      token: await sign(pushClaims({ run_id: run })),
      profile: "apply",
      workspace: "macros",
    });
    if (!exchanged.ok) throw new Error(await outcome(exchanged));
    released = {
      kind: "ci",
      token: githubTokenResponseSchema.parse(await exchanged.json())
        .accessToken,
    };
  });

  beforeEach(async () => {
    await h.db.delete(tfStateLocks);
    await h.db.delete(deployments);
    await h.ownerWrite(DEV, MEMORY);
  });

  afterAll(async () => {
    await h.close();
  });

  describe("a dev token's state", () => {
    test("locks, reads, writes and unlocks the --dev state, leaving the workspace's own alone", async () => {
      await h.call(STATE, { method: "POST", body: stateDocument(1) });
      const info = lockInfo("dev-run");
      expect((await send(dev, "LOCK", DEV_STATE, info)).status).toBe(200);
      expect(await heldLock("macros--dev")).toBe("dev-run");
      expect(await heldLock("macros")).toBeNull();
      expect(
        await result(dev, "POST", `${DEV_STATE}?ID=dev-run`, stateDocument(5)),
      ).toBe("200");
      expect(await (await send(dev, "GET", DEV_STATE)).text()).toBe(
        stateDocument(5),
      );
      expect(await (await send(owner, "GET", STATE)).text()).toBe(
        stateDocument(1),
      );
      expect((await send(dev, "UNLOCK", DEV_STATE, info)).status).toBe(200);
      expect(await heldLock("macros--dev")).toBeNull();
    });

    for (const path of [
      STATE,
      `${STATE}/lock`,
      "/tfstate/macros-admin--dev",
      "/tfstate/stockwatcher--dev",
      "/tfstate/macros--dev--dev",
      "/tfstate/macros--staging",
      "/tfstate/macros-dev",
      "/tfstate/macros--DEV",
      "/tfstate/macros%2D%2Ddev",
      `${DEV_STATE}/../macros`,
      `${DEV_STATE}/%2e%2e/macros`,
      `${DEV_STATE}/`,
    ]) {
      test(`has nothing at ${path}`, async () => {
        for (const method of ["GET", "POST", "LOCK", "UNLOCK"])
          expect(
            await result(
              dev,
              method,
              path,
              method === "GET" ? undefined : lockInfo("x"),
            ),
          ).toBe(FORBIDDEN);
        expect(await heldLock("macros")).toBeNull();
      });
    }

    test("plan and apply cannot touch the --dev state", async () => {
      for (const as of [plan, apply, released])
        for (const [method, path] of [
          ["GET", DEV_STATE],
          ["POST", DEV_STATE],
          ["LOCK", DEV_STATE],
          ["UNLOCK", DEV_STATE],
          ["POST", `${DEV_STATE}/lock`],
          ["POST", `${DEV_STATE}/unlock`],
        ] as const)
          expect(
            await result(
              as,
              method,
              path,
              method === "GET" ? undefined : lockInfo("x"),
            ),
          ).toBe(FORBIDDEN);
      expect(await heldLock("macros--dev")).toBeNull();
    });
  });

  describe("releasing locks", () => {
    const lock = async (as: Credential, state: string, id: string) =>
      (await send(as, "LOCK", state, lockInfo(id))).status;
    const unlock = async (as: Credential, state: string, id: string) =>
      (await send(as, "UNLOCK", state, lockInfo(id))).status;

    test("a dev token releases another dev run's lock with its ID only", async () => {
      const other = (await h.mint("dev", "macros")).as;
      expect(await lock(other, DEV_STATE, "theirs")).toBe(200);
      expect(await unlock(dev, DEV_STATE, "wrong")).toBe(423);
      expect(await heldLock("macros--dev")).toBe("theirs");
      expect(await unlock(dev, DEV_STATE, "theirs")).toBe(200);
      expect(await heldLock("macros--dev")).toBeNull();
    });

    test("a dev token cannot release the owner's lock", async () => {
      expect(await lock(owner, DEV_STATE, "owners")).toBe(200);
      expect(await unlock(dev, DEV_STATE, "owners")).toBe(423);
      expect(await heldLock("macros--dev")).toBe("owners");
    });

    test("an apply token from a release approval releases a plan's lock and an apply's", async () => {
      for (const holder of [plan, apply]) {
        expect(await lock(holder, STATE, "held")).toBe(200);
        expect(await unlock(released, STATE, "held")).toBe(200);
        expect(await heldLock("macros")).toBeNull();
      }
    });

    test("a plan token cannot release a released apply's lock", async () => {
      expect(await lock(released, STATE, "applys")).toBe(200);
      expect(await unlock(plan, STATE, "applys")).toBe(423);
      expect(await heldLock("macros")).toBe("applys");
    });
  });

  describe("the dev environment", () => {
    test("a dev token reads and changes it", async () => {
      expect(await result(dev, "GET", DEV)).toBe("200");
      const response = await send(dev, "PUT", DEV, {
        memoryReservationMb: 300,
        memoryLimitMb: 600,
      });
      expect(await outcome(response.clone())).toBe("200");
      expect(siteEnvironmentSchema.parse(await response.json())).toMatchObject({
        name: "dev",
        isolated: true,
        memoryReservationMb: 300,
        memoryLimitMb: 600,
      });
    });

    test("a dev token creates it when it does not exist", async () => {
      const { as } = await h.mint("dev", "macros-admin");
      const path = `${siteId("macros-admin")}/environments/dev`;
      expect((await send(owner, "DELETE", path)).ok).toBe(true);
      expect((await send(as, "PUT", path, MEMORY)).ok).toBe(true);
      expect((await environmentRow("dev", "macros-admin"))?.isolated).toBe(
        true,
      );
    });

    for (const [label, body] of [
      ["512 MB reserved", { memoryReservationMb: 512 }],
      [
        "512 MB reserved and a null limit",
        { memoryReservationMb: 512, memoryLimitMb: null },
      ],
      [
        "512 MB reserved and a 2048 MB limit",
        { memoryReservationMb: 512, memoryLimitMb: 2_048 },
      ],
      ["the smallest reservation", { memoryReservationMb: 64 }],
    ] as const) {
      test(`a dev token may ask for ${label}`, async () => {
        expect((await send(dev, "PUT", DEV, body)).ok).toBe(true);
        expect((await environmentRow("dev"))?.memoryReservationMb).toBe(
          body.memoryReservationMb,
        );
      });
    }

    for (const [label, body] of [
      ["513 MB reserved", { memoryReservationMb: 513 }],
      ["a 2049 MB limit", { memoryReservationMb: 512, memoryLimitMb: 2_049 }],
      ["no reservation", {}],
      ["a limit without a reservation", { memoryLimitMb: 1_024 }],
      ["a null reservation", { memoryReservationMb: null }],
      [
        "a null reservation and a limit",
        { memoryReservationMb: null, memoryLimitMb: 1_024 },
      ],
    ] as const) {
      test(`a dev token may not ask for ${label}`, async () => {
        const before = await environmentRow("dev");
        const got = await result(dev, "PUT", DEV, body);
        expect(got).toStartWith("403 ");
        expect(await environmentRow("dev")).toEqual(before);
      });
    }

    test("the owner is not held to the dev token's memory", async () => {
      expect(
        (await send(owner, "PUT", DEV, { memoryReservationMb: 4_096 })).ok,
      ).toBe(true);
    });

    test("a dev token cannot delete it", async () => {
      expect(await result(dev, "DELETE", DEV)).toBe(FORBIDDEN);
      expect(await environmentRow("dev")).toBeDefined();
    });

    for (const path of [
      STAGING,
      `${S}/environments/dev2`,
      `${S}/environments/production`,
      `${S}/environments/DEV`,
      `${S}/environments/d%65v`,
      `${DEV}/`,
      `${DEV}/../staging`,
      `${DEV}/%2e%2e/staging`,
      `${S}/environments`,
      `${siteId("macros-admin")}/environments/dev`,
      `${siteId("stockwatcher", "stockwatcher")}/environments/dev`,
    ]) {
      test(`a dev token has nothing at ${path}`, async () => {
        const staging = await environmentRow("staging");
        for (const method of ["GET", "PUT", "DELETE"])
          expect(
            await result(
              dev,
              method,
              path,
              method === "PUT" ? { memoryReservationMb: 128 } : undefined,
            ),
          ).toBe(FORBIDDEN);
        expect(await environmentRow("staging")).toEqual(staging);
      });
    }

    test("plan and apply cannot touch it", async () => {
      const before = await environmentRow("dev");
      for (const as of [plan, apply, released])
        for (const method of ["GET", "PUT", "DELETE"])
          expect(
            await result(
              as,
              method,
              DEV,
              method === "PUT" ? { memoryReservationMb: 128 } : undefined,
            ),
          ).toBe(FORBIDDEN);
      expect(await environmentRow("dev")).toEqual(before);
    });
  });

  describe("a dev token's deploys", () => {
    test("go into the dev environment", async () => {
      const row = await deployed(dev, { sha: SHA_MAIN, environment: "dev" });
      expect([row.kind, row.environmentId, row.gitSha]).toEqual([
        "environment",
        (await environmentRow("dev"))?.id ?? "",
        SHA_MAIN,
      ]);
    });

    const refused: [string, object | string, RegExp?][] = [
      ["without an environment", { sha: SHA_MAIN }],
      ["without a commit", { environment: "dev" }, REFUSED_OR_INVALID],
      ["with nothing", {}],
      ["with an empty body", ""],
      ["of the production branch", { ref: "main" }],
      ["into another environment", { sha: SHA_MAIN, environment: "staging" }],
      [
        "into production",
        { sha: SHA_MAIN, environment: "production" },
        REFUSED_OR_INVALID,
      ],
      [
        "into a null environment",
        { sha: SHA_MAIN, environment: null },
        REFUSED_OR_INVALID,
      ],
      ["into DEV", { sha: SHA_MAIN, environment: "DEV" }, REFUSED_OR_INVALID],
      [
        "into a list",
        { sha: SHA_MAIN, environment: ["dev"] },
        REFUSED_OR_INVALID,
      ],
      [
        "whose last of two environments is another",
        `{"environment":"dev","sha":"${SHA_MAIN}","environment":"staging"}`,
      ],
    ];
    for (const [label, body, expected = REFUSED] of refused) {
      test(`${label} are refused`, async () => {
        await expectNotDeployed(dev, body, expected);
      });
    }

    test("of another site are refused", async () => {
      for (const site of [
        siteId("macros-admin"),
        siteId("stockwatcher", "stockwatcher"),
      ])
        await expectNotDeployed(
          dev,
          { sha: SHA_MAIN, environment: "dev" },
          FORBIDDEN,
          site,
        );
    });

    test("of a commit off the production branch are refused", async () => {
      await expectNotDeployed(
        dev,
        { sha: SHA_FEATURE, environment: "dev" },
        "400 SHA_NOT_ON_PRODUCTION_BRANCH",
      );
    });

    test("can be followed, unlike another site's", async () => {
      const own = await deployed(dev, { sha: SHA_MAIN, environment: "dev" });
      expect(await result(dev, "GET", `/deployments/${own.id}`)).toBe("200");
      const response = await send(
        owner,
        "POST",
        `${siteId("macros-admin")}/deploy`,
        { sha: SHA_MAIN },
      );
      const { deploymentId } = deploySiteResponseSchema.parse(
        await response.json(),
      );
      expect(await result(dev, "GET", `/deployments/${deploymentId}`)).toBe(
        FORBIDDEN,
      );
    });
  });

  test("a dev token reads nothing else of the site or its group", async () => {
    const paths = [
      "/resourceGroups/macros",
      S,
      `${S}/settings/default`,
      `${S}/settings/dev`,
      `${S}/domains/macros.denizlg24.com`,
      "/resourceGroups/macros/providers/Deniz.KeyVault/vaults/macros-kv",
      "/deployments?group=macros&site=macros",
      "/operations",
      "/accessTokens",
    ];
    const answers: string[] = [];
    for (const path of paths)
      answers.push(`${path} ${await result(dev, "GET", path)}`);
    expect(answers).toEqual(paths.map((path) => `${path} ${FORBIDDEN}`));
  });

  describe("an apply token's deploys", () => {
    test("into an environment are not approved", async () => {
      for (const as of [apply, released])
        for (const environment of ["dev", "staging"])
          await expectNotDeployed(
            as,
            { sha: SHA_MAIN, environment },
            NOT_APPROVED,
          );
    });

    test("from the workspace's own environment take any commit on main", async () => {
      for (const sha of [SHA_MAIN, SHA_OLD]) {
        const row = await deployed(apply, { sha });
        expect([row.kind, row.gitSha]).toEqual(["production", sha]);
      }
    });

    test("from a release approval take the approved commit", async () => {
      const row = await deployed(released, { sha: SHA_MAIN });
      expect([row.kind, row.gitSha]).toEqual(["production", SHA_MAIN]);
    });

    const refused: [string, object | string][] = [
      ["another commit on main", { sha: SHA_OLD }],
      ["another commit, forced", { sha: SHA_OLD, force: true }],
      ["no commit", {}],
      ["an empty body", ""],
      ["the production branch", { ref: "main" }],
    ];
    for (const [label, body] of refused) {
      test(`from a release approval are not approved for ${label}`, async () => {
        await expectNotDeployed(released, body, NOT_APPROVED);
      });
    }

    test("from a release approval are held to the site's own approval", async () => {
      const run = "8000002";
      await h.approve({
        token: await sign(releaseClaims(run)),
        plans: [
          { workspace: "macros-admin", commitSha: SHA_OLD, digest: DIGEST },
        ],
      });
      const exchanged = await h.exchange({
        token: await sign(pushClaims({ run_id: run })),
        profile: "apply",
        workspace: "macros-admin",
      });
      const body = githubTokenResponseSchema.parse(await exchanged.json());
      await expectNotDeployed(
        { kind: "ci", token: body.accessToken },
        { sha: SHA_MAIN },
        NOT_APPROVED,
        siteId("macros-admin"),
      );
    });
  });
});
