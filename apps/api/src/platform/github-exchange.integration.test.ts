import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { join } from "node:path";
import { rmActivity } from "@repo/cloud-core/db/schema";
import {
  formatResourceId,
  type GithubTokenProfile,
  githubTokenResponseSchema,
  groupsManifestSchema,
  parseResourceId,
} from "@repo/schemas/platform";
import { eq } from "drizzle-orm";
import { createRemoteJWKSet } from "jose";
import { memoryGithubTokenStore } from "./github-actions/store";
import {
  applyClaims,
  type Claims,
  CountingRateLimitStore,
  claimsFor,
  githubActionsHarness,
  githubPublicJwk,
  MAIN,
  MINUTE_MS,
  outcome,
  planClaims,
  REPOSITORY,
  seconds,
  sign,
  signingKeys,
  unsigned,
  without,
  workflowRef,
} from "./github-actions.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, registry, project, deploy, vault and tfstate tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

const INVALID = "401 INVALID_OIDC_TOKEN";
const REFUSED = "403 GITHUB_CLAIMS_REFUSED";
const REPLAYED = "409 OIDC_TOKEN_REPLAYED";
const UNAVAILABLE = "503 OIDC_KEYS_UNAVAILABLE";

const WORKSPACES = [
  "forge",
  "cloud",
  "storage",
  "auth",
  "mcp",
  "status",
  "denizlg24",
  "sandbox",
  "browser",
  "email-classifier",
  "speech",
  "macros",
  "macros-admin",
  "macros-vision",
  "nutrition",
  "stockwatcher",
  "stockwatcher-worker",
  "stream",
  "envoy-web",
];
/** Not in infra/platform/groups.yaml, so its group has no independent source. */
const UNDECLARED = "speech";

describeDb("POST /platform/v1/auth/github", () => {
  const h = githubActionsHarness(DATABASE_URL);

  beforeAll(async () => {
    await h.reset();
  });

  afterEach(() => {
    setSystemTime();
  });

  afterAll(async () => {
    await h.close();
  });

  async function attempt(
    token: string,
    profile: GithubTokenProfile = "plan",
    workspace = "macros",
  ): Promise<string> {
    return await outcome(await h.exchange({ token, profile, workspace }));
  }

  async function attemptClaims(
    claims: Claims,
    profile: GithubTokenProfile = "plan",
  ): Promise<string> {
    return await attempt(await sign(claims), profile);
  }

  describe("a successful exchange", () => {
    test("answers the token, its binding and where the state lives", async () => {
      const before = Date.now();
      const response = await h.exchange({
        token: await sign(planClaims()),
        profile: "plan",
        workspace: "macros",
      });
      const after = Date.now();
      expect(response.status).toBe(200);
      const body = githubTokenResponseSchema
        .strict()
        .parse(await response.json());
      expect(body.accessToken).toStartWith("dzg_");
      expect(body.tokenType).toBe("Bearer");
      expect(body.expiresIn).toBe(900);
      expect(body.profile).toBe("plan");
      expect(body.workspace).toBe("macros");
      expect(body.site).toBe(
        "/resourceGroups/macros/providers/Deniz.Web/sites/macros",
      );
      expect(body.stateAddress).toBe("/platform/v1/tfstate/macros");
      const expires = new Date(body.expiresAt).getTime();
      expect(expires).toBeGreaterThanOrEqual(before + 900_000 - 1_000);
      expect(expires).toBeLessThanOrEqual(after + 900_000 + 1_000);
    });

    test("is not cacheable", async () => {
      const response = await h.exchange({
        token: await sign(planClaims()),
        profile: "plan",
        workspace: "macros",
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
    });

    test("answers the apply profile for an apply exchange", async () => {
      const response = await h.exchange({
        token: await sign(applyClaims("stockwatcher-worker")),
        profile: "apply",
        workspace: "stockwatcher-worker",
      });
      expect(response.status).toBe(200);
      const body = githubTokenResponseSchema.parse(await response.json());
      expect(body.profile).toBe("apply");
      expect(body.workspace).toBe("stockwatcher-worker");
      expect(body.stateAddress).toBe(
        "/platform/v1/tfstate/stockwatcher-worker",
      );
    });

    test("two exchanges issue two different tokens", async () => {
      const [first, second] = [
        await h.mint("plan", "macros"),
        await h.mint("plan", "macros"),
      ];
      expect(first.accessToken).not.toBe(second.accessToken);
    });

    for (const workspace of WORKSPACES) {
      test(`knows the workspace ${workspace} and the group its site is in`, async () => {
        const { response } = await h.mint("plan", workspace);
        expect(response.workspace).toBe(workspace);
        const site = parseResourceId(response.site);
        expect(site?.type).toBe("Deniz.Web/sites");
        expect(site?.names).toEqual([workspace]);
        if (workspace === UNDECLARED) return;

        const manifest = groupsManifestSchema.parse(
          Bun.YAML.parse(
            await Bun.file(
              join(import.meta.dir, "../../../../infra/platform/groups.yaml"),
            ).text(),
          ),
        );
        const group = Object.entries(manifest.groups).find(([, entry]) =>
          entry.sites.some((item) => (item.as ?? item.target) === workspace),
        )?.[0];
        if (group === undefined) throw new Error(`${workspace} has no group`);
        expect(response.site).toBe(
          formatResourceId({
            group,
            type: "Deniz.Web/sites",
            names: [workspace],
          }),
        );
      });
    }
  });

  describe("the request body", () => {
    const valid = async () => ({
      token: await sign(planClaims()),
      profile: "plan",
      workspace: "macros",
    });

    const changes: [string, Record<string, string | number | null>][] = [
      ["an extra field", { site: "macros" }],
      ["an empty token", { token: "" }],
      ["a token above 16384 characters", { token: "x".repeat(16_385) }],
      ["a token that is not a string", { token: 7 }],
      ["an unknown profile", { profile: "destroy" }],
      ["a null profile", { profile: null }],
      ["an uppercase workspace", { workspace: "Macros" }],
      ["a one-letter workspace", { workspace: "m" }],
      ["a workspace with a slash", { workspace: "macros/lock" }],
      ["a workspace with a dot", { workspace: "macros.db" }],
      ["a 64-character workspace", { workspace: `m${"a".repeat(63)}` }],
      ["an empty workspace", { workspace: "" }],
    ];
    for (const [label, change] of changes) {
      test(`${label} is 400 INVALID_INPUT`, async () => {
        expect(
          await outcome(await h.exchange({ ...(await valid()), ...change })),
        ).toBe("400 INVALID_INPUT");
      });
    }

    for (const field of ["token", "profile", "workspace"]) {
      test(`a missing ${field} is 400 INVALID_INPUT`, async () => {
        const body = Object.fromEntries(
          Object.entries(await valid()).filter(([key]) => key !== field),
        );
        expect(await outcome(await h.exchange(body))).toBe("400 INVALID_INPUT");
      });
    }

    for (const [label, body] of [
      ["an empty body", ""],
      ["a body that is not JSON", "token=abc"],
      ["a JSON array", "[]"],
      ["a JSON null", "null"],
    ] as const) {
      test(`${label} is 400 INVALID_INPUT`, async () => {
        expect(await outcome(await h.exchange(body))).toBe("400 INVALID_INPUT");
      });
    }
  });

  describe("the request size", () => {
    const padded = (token: string, bytes: number): string => {
      const body = JSON.stringify({
        token,
        profile: "plan",
        workspace: "macros",
      });
      return body + " ".repeat(bytes - body.length);
    };

    test("a valid body under 32 KB is accepted", async () => {
      const token = await sign(planClaims());
      expect(await outcome(await h.exchange(padded(token, 31_000)))).toBe(
        "200",
      );
    });

    test("a body over 32 KB is refused and does not use the token up", async () => {
      const token = await sign(planClaims());
      const response = await h.exchange(padded(token, 33_000));
      expect([400, 413]).toContain(response.status);
      expect(await attempt(token)).toBe("200");
    });
  });

  describe("the OIDC token's signature", () => {
    test("a token signed by another key is refused", async () => {
      expect(
        await attempt(await sign(planClaims(), "RS256", signingKeys.stranger)),
      ).toBe(INVALID);
    });

    test("claims changed after signing are refused", async () => {
      const [header, , signature] = (await sign(planClaims())).split(".");
      const payload = Buffer.from(
        JSON.stringify(planClaims({ actor: "someone-else" })),
      ).toString("base64url");
      expect(await attempt(`${header}.${payload}.${signature}`)).toBe(INVALID);
    });

    test("an unsigned token (alg none) is refused", async () => {
      expect(await attempt(unsigned(planClaims()))).toBe(INVALID);
    });

    test("HS256 keyed with the public key is refused", async () => {
      expect(
        await attempt(
          await sign(planClaims(), "HS256", signingKeys.publicKeyAsSecret),
        ),
      ).toBe(INVALID);
    });

    for (const alg of ["RS384", "RS512", "PS256", "PS512"]) {
      test(`a valid ${alg} signature from the trusted key is refused`, async () => {
        expect(await attempt(await sign(planClaims(), alg))).toBe(INVALID);
      });
    }

    test("a valid ES256 signature is refused", async () => {
      expect(
        await attempt(await sign(planClaims(), "ES256", signingKeys.ec)),
      ).toBe(INVALID);
    });

    for (const token of ["garbage", "a.b.c", "..", "dzg_not-a-jwt"]) {
      test(`"${token}" is refused`, async () => {
        expect(await attempt(token)).toBe(INVALID);
      });
    }
  });

  describe("the OIDC token's issuer and audience", () => {
    for (const iss of [
      "https://token.actions.githubusercontent.com/",
      "https://token.actions.githubusercontent.com/denizlg24",
      "http://token.actions.githubusercontent.com",
      "https://token.actions.githubusercontent.com.evil.example",
    ]) {
      test(`issuer ${iss} is refused`, async () => {
        expect(await attemptClaims(planClaims({ iss }))).toBe(INVALID);
      });
    }

    const audiences: [string, string | string[]][] = [
      ["another audience", "https://github.com/denizlg24"],
      ["a longer audience", "deniz-cloud:terraform:apply"],
      ["a differently cased audience", "Deniz-Cloud:Terraform"],
      ["a one-element array", ["deniz-cloud:terraform"]],
      ["an array holding it", ["deniz-cloud:terraform", "sts.amazonaws.com"]],
      ["an empty array", []],
    ];
    for (const [label, aud] of audiences) {
      test(`${label} is refused`, async () => {
        expect(await attemptClaims(planClaims({ aud }))).toBe(INVALID);
      });
    }
  });

  describe("the OIDC token's times", () => {
    test("expired 20 s ago is within the skew", async () => {
      expect(await attemptClaims(planClaims({ exp: seconds(-20) }))).toBe(
        "200",
      );
    });

    test("expired 40 s ago is refused", async () => {
      expect(await attemptClaims(planClaims({ exp: seconds(-40) }))).toBe(
        INVALID,
      );
    });

    test("valid in 20 s is within the skew", async () => {
      expect(await attemptClaims(planClaims({ nbf: seconds(20) }))).toBe("200");
    });

    test("valid in 40 s is refused", async () => {
      expect(await attemptClaims(planClaims({ nbf: seconds(40) }))).toBe(
        INVALID,
      );
    });

    test("issued 9 min 50 s ago is accepted", async () => {
      expect(
        await attemptClaims(
          planClaims({ iat: seconds(-590), nbf: seconds(-590) }),
        ),
      ).toBe("200");
    });

    // 40 s past the limit, so it holds whether or not the skew applies to iat.
    test("issued 10 min 40 s ago is refused although it has not expired", async () => {
      expect(
        await attemptClaims(
          planClaims({
            iat: seconds(-640),
            nbf: seconds(-640),
            exp: seconds(3_600),
          }),
        ),
      ).toBe(INVALID);
    });
  });

  describe("the OIDC token's claims", () => {
    for (const claim of [
      "iss",
      "aud",
      "jti",
      "sub",
      "exp",
      "iat",
      "nbf",
      "repository",
      "repository_id",
      "repository_owner_id",
      "workflow_ref",
      "job_workflow_ref",
      "event_name",
      "ref",
      "sha",
      "run_id",
      "run_attempt",
      "actor",
    ]) {
      test(`a token without ${claim} is refused`, async () => {
        expect(await attemptClaims(without(planClaims(), claim))).toBe(INVALID);
      });
    }

    for (const claim of ["run_id", "run_attempt"]) {
      for (const value of ["", "12a", "-1", "1.5", " 12", "12\n", "0x1f"]) {
        test(`${claim} ${JSON.stringify(value)} is not numeric and is refused`, async () => {
          expect(await attemptClaims(planClaims({ [claim]: value }))).toBe(
            INVALID,
          );
        });
      }
    }
  });

  describe("the repository", () => {
    test("another repository id is refused even when the names match", async () => {
      expect(
        await attemptClaims(planClaims({ repository_id: "1268692170" })),
      ).toBe(REFUSED);
    });

    test("another owner id is refused even when the names match", async () => {
      expect(
        await attemptClaims(planClaims({ repository_owner_id: "112947912" })),
      ).toBe(REFUSED);
    });

    test("another repository that calls the trusted workflow is refused", async () => {
      expect(
        await attemptClaims(
          planClaims({
            repository: "stranger/fork",
            repository_id: "42",
            repository_owner_id: "43",
          }),
        ),
      ).toBe(REFUSED);
    });
  });

  describe("the workflow", () => {
    const ref = "refs/pull/12/merge";
    const wrong: [string, string][] = [
      [
        "another workflow file",
        `${REPOSITORY}/.github/workflows/ci.yml@${ref}`,
      ],
      ["the .yaml spelling", `${workflowRef(ref).replace(".yml", ".yaml")}`],
      ["another ref", workflowRef(MAIN)],
      ["no ref", workflowRef(ref).replace(`@${ref}`, "")],
      ["a longer ref", `${workflowRef(ref)}/x`],
      ["another repository", workflowRef(ref, "stranger/workflows")],
      ["a prefix", `x${workflowRef(ref)}`],
      [
        "a nested directory",
        `${REPOSITORY}/evil/.github/workflows/terraform.yml@${ref}`,
      ],
      ["another case", workflowRef(ref).toUpperCase()],
    ];
    for (const claim of ["workflow_ref", "job_workflow_ref"]) {
      for (const [label, value] of wrong) {
        test(`${claim} with ${label} is refused`, async () => {
          expect(await attemptClaims(planClaims({ [claim]: value }))).toBe(
            REFUSED,
          );
        });
      }
    }
  });

  describe("the plan profile", () => {
    for (const [event, ref] of [
      ["pull_request", "refs/pull/1/merge"],
      ["pull_request", "refs/pull/98765/merge"],
      ["push", MAIN],
      ["workflow_dispatch", MAIN],
      ["schedule", MAIN],
    ] as const) {
      test(`accepts ${event} on ${ref}`, async () => {
        expect(await attemptClaims(claimsFor(event, ref))).toBe("200");
      });
    }

    for (const [event, ref] of [
      ["pull_request", MAIN],
      ["pull_request", "refs/pull/12/head"],
      ["pull_request", "refs/pull/abc/merge"],
      ["pull_request", "refs/pull//merge"],
      ["pull_request", "refs/pull/12/merge/extra"],
      ["pull_request", "refs/heads/refs/pull/12/merge"],
      ["pull_request_target", MAIN],
      ["pull_request_target", "refs/pull/12/merge"],
      ["push", "refs/heads/feature"],
      ["push", "refs/heads/main-evil"],
      ["push", "refs/heads/feature/main"],
      ["push", "refs/tags/main"],
      ["push", "refs/pull/12/merge"],
      ["push", "main"],
      ["workflow_dispatch", "refs/heads/feature"],
      ["schedule", "refs/heads/feature"],
      ["workflow_run", MAIN],
      ["issue_comment", MAIN],
      ["merge_group", MAIN],
    ] as const) {
      test(`refuses ${event} on ${ref}`, async () => {
        expect(await attemptClaims(claimsFor(event, ref))).toBe(REFUSED);
      });
    }
  });

  describe("the apply profile", () => {
    const environment = "terraform-apply-macros";

    for (const event of ["push", "workflow_dispatch"]) {
      test(`accepts ${event} on main from the workspace's environment`, async () => {
        expect(
          await attemptClaims(claimsFor(event, MAIN, { environment }), "apply"),
        ).toBe("200");
      });

      test(`refuses ${event} on main without an environment`, async () => {
        expect(await attemptClaims(claimsFor(event, MAIN), "apply")).toBe(
          REFUSED,
        );
      });

      test(`refuses ${event} on another branch`, async () => {
        expect(
          await attemptClaims(
            claimsFor(event, "refs/heads/feature", { environment }),
            "apply",
          ),
        ).toBe(REFUSED);
      });
    }

    for (const other of [
      "production",
      "terraform-apply",
      "terraform-apply-",
      "terraform-apply-stream",
      "terraform-apply-macros-admin",
      "Terraform-Apply-macros",
      "",
    ]) {
      test(`refuses the environment "${other}"`, async () => {
        expect(
          await attemptClaims(
            applyClaims("macros", { environment: other }),
            "apply",
          ),
        ).toBe(REFUSED);
      });
    }

    test("refuses the environment of a workspace whose name this one extends", async () => {
      expect(
        await attempt(
          await sign(applyClaims("macros")),
          "apply",
          "macros-admin",
        ),
      ).toBe(REFUSED);
    });

    for (const [event, ref] of [
      ["pull_request", "refs/pull/12/merge"],
      ["pull_request_target", MAIN],
      ["schedule", MAIN],
      ["workflow_run", MAIN],
    ] as const) {
      test(`refuses ${event} on ${ref}`, async () => {
        expect(
          await attemptClaims(claimsFor(event, ref, { environment }), "apply"),
        ).toBe(REFUSED);
      });
    }
  });

  test("a well-formed workspace that is not on the list is 404 UNKNOWN_WORKSPACE", async () => {
    for (const workspace of ["shortn-api", "platform", "macros-db", "nope"]) {
      expect(await attempt(await sign(planClaims()), "plan", workspace)).toBe(
        "404 UNKNOWN_WORKSPACE",
      );
    }
  });

  describe("replay", () => {
    test("the same token exchanges once", async () => {
      const token = await sign(planClaims());
      expect(await attempt(token)).toBe("200");
      expect(await attempt(token)).toBe(REPLAYED);
    });

    test("a replay for another profile or workspace is refused", async () => {
      const token = await sign(applyClaims("macros"));
      expect(await attempt(token, "apply")).toBe("200");
      expect(await attempt(token, "plan")).toBe(REPLAYED);
      expect(await attempt(token, "plan", "stream")).toBe(REPLAYED);
    });

    test("another token carrying a used jti is refused", async () => {
      const jti = crypto.randomUUID();
      expect(await attemptClaims(planClaims({ jti }))).toBe("200");
      expect(await attemptClaims(planClaims({ jti, run_id: "77" }))).toBe(
        REPLAYED,
      );
    });

    test("exactly one of twenty concurrent exchanges succeeds", async () => {
      const token = await sign(planClaims());
      const outcomes = await Promise.all(
        Array.from({ length: 20 }, () => attempt(token)),
      );
      expect([...outcomes].sort()).toEqual([
        "200",
        ...Array.from({ length: 19 }, () => REPLAYED),
      ]);
    });

    test("a token still inside the skew after expiry cannot be replayed", async () => {
      const token = await sign(planClaims({ exp: seconds(5) }));
      expect(await attempt(token)).toBe("200");
      setSystemTime(new Date(Date.now() + 20_000));
      expect(await attempt(token)).toBe(REPLAYED);
    });

    test("attempts refused for the body, the claims and the workspace leave the token usable", async () => {
      const token = await sign(planClaims());
      expect(
        await outcome(
          await h.exchange({ token, profile: "plan", workspace: "Macros" }),
        ),
      ).toBe("400 INVALID_INPUT");
      expect(await attempt(token, "apply")).toBe(REFUSED);
      expect(await attempt(token, "plan", "nope")).toBe(
        "404 UNKNOWN_WORKSPACE",
      );
      expect(await attempt(token)).toBe("200");
    });
  });

  describe("GitHub's keys", () => {
    async function withKeys(
      handler: () => Response | Promise<Response>,
      check: (app: ReturnType<typeof h.appWith>) => Promise<void>,
    ): Promise<void> {
      const server = Bun.serve({ port: 0, fetch: handler });
      try {
        await check(
          h.appWith({
            githubActions: {
              tokens: memoryGithubTokenStore(),
              keys: createRemoteJWKSet(new URL(server.url), {
                timeoutDuration: 200,
                cooldownDuration: 0,
              }),
            },
          }),
        );
      } finally {
        await server.stop(true);
      }
    }
    const jwks = (kid: string) => () =>
      Response.json({
        keys: [{ ...githubPublicJwk, kid, alg: "RS256", use: "sig" }],
      });
    const send = async (
      app: ReturnType<typeof h.appWith>,
      token: string,
    ): Promise<string> =>
      await outcome(
        await h.exchange({ token, profile: "plan", workspace: "macros" }, app),
      );

    test("a published key verifies the token", async () => {
      await withKeys(jwks("github-test-key"), async (app) => {
        expect(await send(app, await sign(planClaims()))).toBe("200");
      });
    });

    test("a key GitHub does not publish is a bad signature, not an outage", async () => {
      await withKeys(jwks("another-key"), async (app) => {
        expect(await send(app, await sign(planClaims()))).toBe(INVALID);
      });
    });

    test("an error answer is 503 OIDC_KEYS_UNAVAILABLE", async () => {
      await withKeys(
        () => new Response("down", { status: 500 }),
        async (app) => {
          expect(await send(app, await sign(planClaims()))).toBe(UNAVAILABLE);
        },
      );
    });

    test("a timeout is 503 OIDC_KEYS_UNAVAILABLE", async () => {
      await withKeys(
        async () => {
          await Bun.sleep(1_000);
          return new Response("late");
        },
        async (app) => {
          expect(await send(app, await sign(planClaims()))).toBe(UNAVAILABLE);
        },
      );
    });

    test("a refused connection is 503 OIDC_KEYS_UNAVAILABLE", async () => {
      const server = Bun.serve({ port: 0, fetch: () => new Response("") });
      const url = new URL(server.url);
      await server.stop(true);
      const app = h.appWith({
        githubActions: {
          tokens: memoryGithubTokenStore(),
          keys: createRemoteJWKSet(url),
        },
      });
      expect(await send(app, await sign(planClaims()))).toBe(UNAVAILABLE);
    });

    test("an outage leaves the token usable once the keys are back", async () => {
      let down = true;
      const serve = jwks("github-test-key");
      await withKeys(
        () => (down ? new Response("down", { status: 500 }) : serve()),
        async (app) => {
          const token = await sign(planClaims());
          expect(await send(app, token)).toBe(UNAVAILABLE);
          down = false;
          expect(await send(app, token)).toBe("200");
        },
      );
    });
  });

  describe("the rate limit", () => {
    test("allows 120 requests per IP in 15 minutes and refuses the 121st", async () => {
      const app = h.appWith({ rateLimitStore: new CountingRateLimitStore() });
      const from = async (ip: string) =>
        (await h.exchange({}, app, { "CF-Connecting-IP": ip })).status;

      const first: number[] = [];
      for (let index = 0; index < 120; index++)
        first.push(await from("203.0.113.7"));
      expect(first.filter((status) => status !== 400)).toEqual([]);
      expect(await from("203.0.113.7")).toBe(429);
      expect(await from("203.0.113.8")).toBe(400);

      const start = Date.now();
      setSystemTime(new Date(start + 14 * MINUTE_MS));
      expect(await from("203.0.113.7")).toBe(429);
      setSystemTime(new Date(start + 15 * MINUTE_MS + 1_000));
      expect(await from("203.0.113.7")).toBe(400);
    });
  });

  describe("with the exchange switched off", () => {
    test("an exchange is 401", async () => {
      const response = await h.exchange(
        {
          token: await sign(planClaims()),
          profile: "plan",
          workspace: "macros",
        },
        h.appWith({ githubActions: null }),
      );
      expect(response.status).toBe(401);
    });

    test("a token issued before is refused", async () => {
      const { as } = await h.mint("plan", "macros");
      const response = await h.call(
        "/tfstate/macros",
        { as },
        h.appWith({ githubActions: null }),
      );
      expect(response.status).toBe(401);
    });
  });

  describe("audit", () => {
    async function entriesFor(action: string, run: string) {
      return (await h.activity()).filter(
        (entry) =>
          entry.action === action && JSON.stringify(entry).includes(run),
      );
    }

    test("a success records github_actions.token_issued against the run", async () => {
      const { runId } = await h.mint("apply", "macros");
      const issued = await entriesFor("github_actions.token_issued", runId);
      expect(issued).toHaveLength(1);
      expect(issued[0]?.actorType).toBe("system");
      expect(issued[0]?.actorId).toBe(`github-actions:${runId}`);
      const metadata = Object.values(issued[0]?.metadata ?? {}).map(String);
      expect(metadata).toContain(REPOSITORY);
      expect(metadata).toContain(runId);
      expect(metadata).toContain("macros");
      expect(metadata.join(" ")).toContain("terraform.yml");
    });

    test("a success adds one platform activity on the site, naming the attempt", async () => {
      await h.exchange({
        token: await sign(
          applyClaims("macros", { run_id: "555001", run_attempt: "3" }),
        ),
        profile: "apply",
        workspace: "macros",
      });
      const rows = await h.db
        .select()
        .from(rmActivity)
        .where(eq(rmActivity.action, "githubActions/apply/run/555001.3"));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.resourceId).toBe(
        "/resourceGroups/macros/providers/Deniz.Web/sites/macros",
      );
      expect(rows[0]?.groupName).toBe("macros");
    });

    test("each refusal records github_actions.token_refused and no activity on the site", async () => {
      const replayed = await sign(planClaims({ run_id: "555100" }));
      expect(await attempt(replayed)).toBe("200");
      const siteActivityBefore = (await h.db.select().from(rmActivity)).length;
      const cases: [string, () => Promise<string>][] = [
        [INVALID, () => attempt("not-a-token")],
        [REFUSED, () => attemptClaims(planClaims({ repository_id: "1" }))],
        [
          "404 UNKNOWN_WORKSPACE",
          async () => attempt(await sign(planClaims()), "plan", "nope"),
        ],
        [REPLAYED, () => attempt(replayed)],
      ];
      for (const [expected, run] of cases) {
        const count = async () =>
          (await h.activity()).filter(
            (entry) => entry.action === "github_actions.token_refused",
          ).length;
        const before = await count();
        expect(await run()).toBe(expected);
        expect(`${expected}: ${(await count()) - before}`).toBe(
          `${expected}: 1`,
        );
      }
      expect(await h.db.select().from(rmActivity)).toHaveLength(
        siteActivityBefore,
      );
    });

    test("no entry contains the OIDC token or the issued one", async () => {
      const { accessToken, oidcToken } = await h.mint("apply", "macros");
      const refused = await sign(planClaims({ repository_id: "1" }));
      expect(await attempt(refused)).toBe(REFUSED);
      expect(await attempt(oidcToken, "apply")).toBe(REPLAYED);
      const written =
        JSON.stringify(await h.activity()) +
        JSON.stringify(await h.db.select().from(rmActivity));
      for (const secret of [accessToken, oidcToken, refused])
        expect(written.includes(secret)).toBe(false);
    });
  });
});
