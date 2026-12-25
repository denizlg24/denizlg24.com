import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  type GithubApprovedPlan,
  type GithubTokenProfile,
  githubReleaseApprovalResponseSchema,
  githubTokenResponseSchema,
} from "@repo/schemas/platform";

import {
  applyClaims,
  type Claims,
  claimsFor,
  githubActionsHarness,
  MAIN,
  MINUTE_MS,
  outcome,
  pushClaims,
  REPOSITORY,
  releaseClaims,
  SHA_MAIN,
  sign,
  signingKeys,
  unsigned,
  workflowRef,
} from "./github-actions.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy, vault and tfstate tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const INVALID_TOKEN = "401 INVALID_OIDC_TOKEN";
const REFUSED = "403 GITHUB_CLAIMS_REFUSED";
const REPLAYED = "409 OIDC_TOKEN_REPLAYED";
const CONFLICT = "409 APPROVAL_CONFLICT";
const INVALID_INPUT = "400 INVALID_INPUT";
const DAY_MS = 24 * 60 * MINUTE_MS;
const OTHER_SHA = "c".repeat(40);
const DIGEST = "d".repeat(64);
const PULL = "refs/pull/12/merge";

const planOf = (
  workspace: string,
  overrides: Partial<GithubApprovedPlan> = {},
): GithubApprovedPlan => ({
  workspace,
  commitSha: SHA_MAIN,
  digest: DIGEST,
  ...overrides,
});

describeDb("approving a release from the gated job", () => {
  const h = githubActionsHarness(DATABASE_URL);
  let lastRun = 7_000_000;
  /** Every test approves a run of its own. */
  const newRun = (): string => String(++lastRun);

  beforeAll(async () => {
    await h.reset();
  });

  afterEach(() => {
    setSystemTime();
  });

  afterAll(async () => {
    await h.close();
  });

  async function approve(
    claims: Claims,
    plans: readonly object[] = [planOf("macros")],
  ): Promise<string> {
    return await outcome(
      await h.approve({ token: await sign(claims), plans: [...plans] }),
    );
  }

  async function exchange(
    claims: Claims,
    workspace = "macros",
    profile: GithubTokenProfile = "apply",
  ): Promise<string> {
    return await outcome(
      await h.exchange({ token: await sign(claims), profile, workspace }),
    );
  }

  /** What an ungated job of the run gets when it asks for `apply`. */
  const applyIn = (run: string, workspace = "macros") =>
    exchange(pushClaims({ run_id: run }), workspace);

  describe("a granted approval", () => {
    test("names the run and its workspaces, lasts 24 hours and is not cacheable", async () => {
      const run = newRun();
      const before = Date.now();
      const response = await h.approve({
        token: await sign(releaseClaims(run)),
        plans: [planOf("macros"), planOf("stream")],
      });
      const after = Date.now();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = githubReleaseApprovalResponseSchema
        .strict()
        .parse(await response.json());
      expect(body.runId).toBe(run);
      expect([...body.workspaces].sort()).toEqual(["macros", "stream"]);
      const expires = new Date(body.expiresAt).getTime();
      expect(expires).toBeGreaterThanOrEqual(before + DAY_MS - 1_000);
      expect(expires).toBeLessThanOrEqual(after + DAY_MS + 1_000);
    });

    test("works from a manual dispatch on main", async () => {
      const run = newRun();
      const claims = claimsFor("workflow_dispatch", MAIN, {
        environment: "terraform-production",
        run_id: run,
      });
      expect(await approve(claims)).toBe("200");
      expect(
        await exchange(claimsFor("workflow_dispatch", MAIN, { run_id: run })),
      ).toBe("200");
    });

    test("lets the run's ungated jobs take apply tokens for each workspace it names", async () => {
      const run = newRun();
      expect(
        await approve(releaseClaims(run), [planOf("macros"), planOf("stream")]),
      ).toBe("200");
      const response = await h.exchange({
        token: await sign(pushClaims({ run_id: run })),
        profile: "apply",
        workspace: "macros",
      });
      expect(response.status).toBe(200);
      const body = githubTokenResponseSchema.parse(await response.json());
      expect([body.profile, body.workspace, body.stateAddress]).toEqual([
        "apply",
        "macros",
        "/platform/v1/tfstate/macros",
      ]);
      expect(await applyIn(run, "stream")).toBe("200");
    });

    test("stops working after 24 hours", async () => {
      const run = newRun();
      const start = Date.now();
      expect(await approve(releaseClaims(run))).toBe("200");
      setSystemTime(new Date(start + DAY_MS - MINUTE_MS));
      expect(await applyIn(run)).toBe("200");
      setSystemTime(new Date(start + DAY_MS + MINUTE_MS));
      expect(await applyIn(run)).toBe(REFUSED);
    });
  });

  describe("who may approve", () => {
    const environments: [string, string | null][] = [
      ["no environment", null],
      ["an empty environment", ""],
      ["production", "production"],
      ["the workspace's own environment", "terraform-apply-macros"],
      ["another case", "Terraform-Production"],
      ["a longer name", "terraform-production-2"],
      ["a shorter name", "terraform-prod"],
    ];
    for (const [label, environment] of environments) {
      test(`a job in ${label} is refused, and the run stays unapproved`, async () => {
        const run = newRun();
        const claims = pushClaims({
          run_id: run,
          ...(environment === null ? {} : { environment }),
        });
        expect(await approve(claims)).toBe(REFUSED);
        expect(await applyIn(run)).toBe(REFUSED);
      });
    }

    for (const [event, ref] of [
      ["pull_request", PULL],
      ["pull_request", MAIN],
      ["pull_request_target", MAIN],
      ["push", "refs/heads/feature"],
      ["push", "refs/heads/main-2"],
      ["push", "refs/tags/main"],
      ["workflow_dispatch", "refs/heads/feature"],
      ["schedule", MAIN],
      ["workflow_run", MAIN],
    ] as const) {
      test(`${event} on ${ref} is refused, and the run stays unapproved`, async () => {
        const run = newRun();
        expect(
          await approve(
            claimsFor(event, ref, {
              environment: "terraform-production",
              run_id: run,
            }),
          ),
        ).toBe(REFUSED);
        expect(await applyIn(run)).toBe(REFUSED);
      });
    }

    for (const [label, claims] of [
      ["another repository", { repository_id: "42", repository: "a/fork" }],
      ["another owner", { repository_owner_id: "43" }],
      [
        "another workflow",
        { workflow_ref: `${REPOSITORY}/.github/workflows/ci.yml@${MAIN}` },
      ],
      [
        "a reusable workflow of another file",
        { job_workflow_ref: `${REPOSITORY}/.github/workflows/x.yml@${MAIN}` },
      ],
      [
        "the workflow at another ref",
        { workflow_ref: workflowRef("refs/heads/feature") },
      ],
    ] as const) {
      test(`${label} is refused, and the run stays unapproved`, async () => {
        const run = newRun();
        expect(await approve(releaseClaims(run, claims))).toBe(REFUSED);
        expect(await applyIn(run)).toBe(REFUSED);
      });
    }

    test("a token signed by another key, unsigned or garbage is 401", async () => {
      const run = newRun();
      const plans = [planOf("macros")];
      for (const token of [
        await sign(releaseClaims(run), "RS256", signingKeys.stranger),
        unsigned(releaseClaims(run)),
        "a.b.c",
      ])
        expect(await outcome(await h.approve({ token, plans }))).toBe(
          INVALID_TOKEN,
        );
      expect(await applyIn(run)).toBe(REFUSED);
    });

    test("a platform token in the body does not approve", async () => {
      const { accessToken } = await h.mint("apply", "macros");
      expect(
        await outcome(
          await h.approve({ token: accessToken, plans: [planOf("macros")] }),
        ),
      ).toBe(INVALID_TOKEN);
    });

    test("the same token approves once", async () => {
      const token = await sign(releaseClaims(newRun()));
      const body = { token, plans: [planOf("macros")] };
      expect(await outcome(await h.approve(body))).toBe("200");
      expect(await outcome(await h.approve(body))).toBe(REPLAYED);
    });

    test("a token already exchanged cannot approve, nor the reverse", async () => {
      const run = newRun();
      const spent = await sign(releaseClaims(run));
      expect(
        await outcome(
          await h.exchange({
            token: spent,
            profile: "plan",
            workspace: "macros",
          }),
        ),
      ).toBe("200");
      expect(
        await outcome(
          await h.approve({ token: spent, plans: [planOf("macros")] }),
        ),
      ).toBe(REPLAYED);
      expect(await applyIn(run)).toBe(REFUSED);

      const approving = await sign(releaseClaims(newRun()));
      expect(
        await outcome(
          await h.approve({ token: approving, plans: [planOf("macros")] }),
        ),
      ).toBe("200");
      expect(
        await outcome(
          await h.exchange({
            token: approving,
            profile: "plan",
            workspace: "macros",
          }),
        ),
      ).toBe(REPLAYED);
    });

    test("exactly one of ten concurrent uses of a token approves", async () => {
      const body = {
        token: await sign(releaseClaims(newRun())),
        plans: [planOf("macros")],
      };
      const outcomes = await Promise.all(
        Array.from({ length: 10 }, async () =>
          outcome(await h.approve({ ...body })),
        ),
      );
      expect(outcomes.sort()).toEqual([
        "200",
        ...Array.from({ length: 9 }, () => REPLAYED),
      ]);
    });
  });

  describe("the plans", () => {
    const malformed: [string, readonly object[]][] = [
      ["none", []],
      ["the same workspace twice", [planOf("macros"), planOf("macros")]],
      [
        "the same workspace with two commits",
        [planOf("macros"), planOf("macros", { commitSha: OTHER_SHA })],
      ],
      ["a short commit", [planOf("macros", { commitSha: "abc1234" })]],
      [
        "an upper case commit",
        [planOf("macros", { commitSha: "A".repeat(40) })],
      ],
      ["a branch for a commit", [planOf("macros", { commitSha: "main" })]],
      ["a 63 character digest", [planOf("macros", { digest: "d".repeat(63) })]],
      ["a 65 character digest", [planOf("macros", { digest: "d".repeat(65) })]],
      [
        "a digest that is not hex",
        [planOf("macros", { digest: "g".repeat(64) })],
      ],
      ["a workspace with a slash", [planOf("macros/x")]],
      ["no commit", [{ workspace: "macros", digest: DIGEST }]],
      ["no digest", [{ workspace: "macros", commitSha: SHA_MAIN }]],
      ["no workspace", [{ commitSha: SHA_MAIN, digest: DIGEST }]],
      ["an unknown key", [{ ...planOf("macros"), force: true }]],
      ["one good and one malformed", [planOf("macros"), {}]],
      [
        "101 entries",
        Array.from({ length: 101 }, (_, index) => planOf(`site-${index}`)),
      ],
    ];
    for (const [label, plans] of malformed) {
      test(`${label} is 400 and approves nothing`, async () => {
        const run = newRun();
        expect(await approve(releaseClaims(run), plans)).toBe(INVALID_INPUT);
        expect(await applyIn(run)).toBe(REFUSED);
      });
    }

    test("an unknown key beside them is 400 and approves nothing", async () => {
      const run = newRun();
      expect(
        await outcome(
          await h.approve({
            token: await sign(releaseClaims(run)),
            plans: [planOf("macros")],
            environment: "terraform-production",
          }),
        ),
      ).toBe(INVALID_INPUT);
      expect(await applyIn(run)).toBe(REFUSED);
    });

    for (const [label, body] of [
      ["an empty body", ""],
      ["a body that is not JSON", "token=abc"],
      ["a JSON null", "null"],
      ["no token", { plans: [planOf("macros")] }],
    ] as const) {
      test(`${label} is 400`, async () => {
        expect(await outcome(await h.approve(body))).toBe(INVALID_INPUT);
      });
    }

    test("an unknown workspace is 404 and approves none of the others", async () => {
      const run = newRun();
      expect(
        await approve(releaseClaims(run), [planOf("macros"), planOf("nope")]),
      ).toBe("404 UNKNOWN_WORKSPACE");
      expect(await applyIn(run)).toBe(REFUSED);
    });
  });

  describe("approving a run again", () => {
    test("with the same commit is 200", async () => {
      const run = newRun();
      expect(await approve(releaseClaims(run))).toBe("200");
      expect(await approve(releaseClaims(run))).toBe("200");
      expect(await applyIn(run)).toBe("200");
    });

    test("with another commit is refused and the first approval stands", async () => {
      const run = newRun();
      expect(await approve(releaseClaims(run))).toBe("200");
      expect(
        await approve(releaseClaims(run), [
          planOf("macros", { commitSha: OTHER_SHA }),
        ]),
      ).toBe(CONFLICT);
      expect(await applyIn(run)).toBe("200");
    });

    for (const order of [
      ["macros", "stream"],
      ["stream", "macros"],
    ]) {
      test(`with another commit for ${order.join(" and ")} approves neither, though only macros was approved before`, async () => {
        const run = newRun();
        expect(await approve(releaseClaims(run))).toBe("200");
        expect(
          await approve(
            releaseClaims(run),
            order.map((name) => planOf(name, { commitSha: OTHER_SHA })),
          ),
        ).toBe(CONFLICT);
        expect(await applyIn(run, "stream")).toBe(REFUSED);
        expect(await applyIn(run)).toBe("200");
      });
    }

    test("with another commit for a workspace not approved before adds none", async () => {
      const run = newRun();
      expect(await approve(releaseClaims(run))).toBe("200");
      expect(
        await approve(releaseClaims(run), [
          planOf("stream", { commitSha: OTHER_SHA }),
        ]),
      ).toBe(CONFLICT);
      expect(await applyIn(run, "stream")).toBe(REFUSED);
    });

    for (const [first, second] of [
      ["macros", "stream"],
      ["stream", "macros"],
    ] as const) {
      test(`naming another commit for ${second} than for ${first} in one request approves neither, and the run can still be approved`, async () => {
        const run = newRun();
        expect(
          await approve(releaseClaims(run), [
            planOf(first),
            planOf(second, { commitSha: OTHER_SHA }),
          ]),
        ).toBe(CONFLICT);
        expect(await applyIn(run, first)).toBe(REFUSED);
        expect(await applyIn(run, second)).toBe(REFUSED);

        expect(
          await approve(releaseClaims(run), [planOf(first), planOf(second)]),
        ).toBe("200");
        expect(await applyIn(run, first)).toBe("200");
        expect(await applyIn(run, second)).toBe("200");
      });
    }

    test("two commits at once: one wins, the other conflicts", async () => {
      for (let round = 0; round < 20; round++) {
        const run = newRun();
        const outcomes = await Promise.all(
          [SHA_MAIN, OTHER_SHA].map((commitSha) =>
            approve(releaseClaims(run), [planOf("macros", { commitSha })]),
          ),
        );
        expect(outcomes.sort()).toEqual(["200", CONFLICT]);
      }
    });
  });

  describe("an apply token without an environment", () => {
    test("is refused in a run nobody approved", async () => {
      expect(await applyIn(newRun())).toBe(REFUSED);
    });

    test("is refused when another run was approved", async () => {
      const approved = newRun();
      expect(await approve(releaseClaims(approved))).toBe("200");
      for (const run of [newRun(), `${approved}0`, approved.slice(0, -1)])
        expect(await applyIn(run)).toBe(REFUSED);
    });

    test("is refused for a workspace the approval does not name", async () => {
      const run = newRun();
      expect(await approve(releaseClaims(run))).toBe("200");
      expect(await applyIn(run, "stream")).toBe(REFUSED);
      expect(await applyIn(run, "macros-admin")).toBe(REFUSED);
      expect(await applyIn(run)).toBe("200");
    });

    for (const [event, ref] of [
      ["pull_request", PULL],
      ["pull_request_target", MAIN],
      ["push", "refs/heads/feature"],
      ["workflow_dispatch", "refs/heads/feature"],
      ["schedule", MAIN],
    ] as const) {
      test(`is refused to ${event} on ${ref} of the approved run`, async () => {
        const run = newRun();
        expect(await approve(releaseClaims(run))).toBe("200");
        expect(await exchange(claimsFor(event, ref, { run_id: run }))).toBe(
          REFUSED,
        );
      });
    }
  });

  describe("an apply token with an environment", () => {
    test("needs no approval in the workspace's own environment", async () => {
      expect(await exchange(applyClaims("macros", { run_id: newRun() }))).toBe(
        "200",
      );
    });

    for (const environment of [
      "terraform-production",
      "production",
      "terraform-apply-stream",
      "terraform-apply",
      "dev",
      "",
    ]) {
      test(`is refused in "${environment}", approved or not`, async () => {
        const run = newRun();
        const claims = () => pushClaims({ run_id: run, environment });
        expect(await exchange(claims())).toBe(REFUSED);
        expect(
          await approve(releaseClaims(run), [
            planOf("macros"),
            planOf("stream"),
          ]),
        ).toBe("200");
        expect(await exchange(claims())).toBe(REFUSED);
      });
    }
  });

  describe("the dev profile", () => {
    for (const event of ["push", "workflow_dispatch"]) {
      test(`takes ${event} on main without an approval, with its own state`, async () => {
        const response = await h.exchange({
          token: await sign(claimsFor(event, MAIN)),
          profile: "dev",
          workspace: "macros",
        });
        expect(response.status).toBe(200);
        const body = githubTokenResponseSchema.parse(await response.json());
        expect([body.profile, body.workspace, body.stateAddress]).toEqual([
          "dev",
          "macros",
          "/platform/v1/tfstate/macros--dev",
        ]);
        expect(body.site).toBe(
          "/resourceGroups/macros/providers/Deniz.Web/sites/macros",
        );
      });
    }

    for (const [event, ref] of [
      ["pull_request", PULL],
      ["pull_request", MAIN],
      ["pull_request_target", MAIN],
      ["push", "refs/heads/feature"],
      ["push", "refs/tags/main"],
      ["workflow_dispatch", "refs/heads/feature"],
      ["schedule", MAIN],
    ] as const) {
      test(`refuses ${event} on ${ref}`, async () => {
        expect(await exchange(claimsFor(event, ref), "macros", "dev")).toBe(
          REFUSED,
        );
      });
    }

    test("does not stand for an approval", async () => {
      const run = newRun();
      expect(await exchange(pushClaims({ run_id: run }), "macros", "dev")).toBe(
        "200",
      );
      expect(await applyIn(run)).toBe(REFUSED);
    });
  });
});
