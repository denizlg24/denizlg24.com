import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { join } from "node:path";
import {
  GITHUB_TOKEN_EXCHANGE_PATH,
  GITHUB_TOKEN_PROFILES,
} from "@repo/schemas/platform";

import { TofuSandbox } from "./fake-tofu";
import { deploymentFixture, groupFixture } from "./fixtures";
import {
  GithubActions,
  maskLine,
  maskLines,
  REQUEST_TOKEN,
  withoutMasks,
} from "./github-actions";
import {
  apiError,
  type DzResult,
  errorLine,
  FakeApi,
  json,
  login,
  only,
  PREFIX,
  parseJson,
  TokenCommand,
} from "./harness";

setDefaultTimeout(40_000);

const GROUPS = `${PREFIX}/resourceGroups`;
const GROUP = `${GROUPS}/web`;

let api: FakeApi;
let tofu: TofuSandbox;
let github: GithubActions;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  for (const name of ["prod", "staging", "web"]) {
    api.addGroup(groupFixture(name));
  }
  github = new GithubActions(api);
  tofu = await TofuSandbox.create();
});
afterEach(async () => {
  github.stop();
  await tofu.dispose();
});

/**
 * Runs dz as the job would. The sandbox always has a working client secret
 * too, so any fallback to another source shows up in `api.tokenRequests`.
 */
async function dz(
  args: string[],
  env: Record<string, string | undefined> = {},
): Promise<DzResult> {
  return await tofu.sandbox.run(api, args, {
    env: { ...github.env(), ...env },
  });
}

function bearers(): (string | null)[] {
  return api.requests
    .filter((r) => r.path.startsWith(GROUPS))
    .map((r) => r.headers.get("authorization"));
}

function resourceRequests(): number {
  return bearers().length;
}

/** No token of this run is in the output outside its mask command. */
function expectNoTokens(result: DzResult): void {
  const output = `${result.stdout}\n${withoutMasks(result.stderr)}`;
  for (const token of [...github.idTokens, ...github.accessTokens]) {
    expect(output).not.toContain(token);
  }
}

function expectFailure(result: DzResult, code: string): void {
  expect(withoutMasks(result.stderr)).toContain(code);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(resourceRequests()).toBe(0);
  expect(api.tokenRequests).toEqual([]);
  expectNoTokens(result);
}

describe("GitHub Actions sign-in: the exchange", () => {
  test("the ID token is asked of GitHub for the platform's audience", async () => {
    expect((await dz(["group", "list"])).exitCode).toBe(0);
    const asked = only(github.idTokenRequests);
    expect(asked.method).toBe("GET");
    expect(asked.authorization).toBe(`bearer ${REQUEST_TOKEN}`);
    expect(asked.url.pathname).toBe("/idtoken/job-1");
    expect([...asked.url.searchParams].sort()).toEqual([
      ["api-version", "2.0"],
      ["audience", "deniz-cloud:terraform"],
    ]);
  });

  test("the request URL's own query survives, encoding included", async () => {
    const result = await dz(["group", "list"], {
      ACTIONS_ID_TOKEN_REQUEST_URL: `${github.url}/t?a=x%26y%3Dz&a=2&b=c%20d`,
    });
    expect(result.exitCode).toBe(0);
    expect([...only(github.idTokenRequests).url.searchParams]).toEqual(
      expect.arrayContaining([
        ["a", "x&y=z"],
        ["a", "2"],
        ["b", "c d"],
        ["audience", "deniz-cloud:terraform"],
      ]),
    );
  });

  test("a request URL without a query gets the audience", async () => {
    const result = await dz(["group", "list"], {
      ACTIONS_ID_TOKEN_REQUEST_URL: `${github.url}/t`,
    });
    expect(result.exitCode).toBe(0);
    expect([...only(github.idTokenRequests).url.searchParams]).toEqual([
      ["audience", "deniz-cloud:terraform"],
    ]);
  });

  for (const profile of GITHUB_TOKEN_PROFILES) {
    test(`the ID token is exchanged for a ${profile} token, which is used`, async () => {
      const result = await dz(["group", "list"], {
        DZ_GITHUB_PROFILE: profile,
        DZ_GITHUB_WORKSPACE: "my-site",
      });
      expect(result.exitCode).toBe(0);
      const exchange = only(github.exchanges);
      expect(exchange.target).toBe(GITHUB_TOKEN_EXCHANGE_PATH);
      expect(parseJson(exchange.body)).toEqual({
        token: only(github.idTokens),
        profile,
        workspace: "my-site",
      });
      expect(exchange.headers.get("authorization")).toBeNull();
      expect(exchange.headers.get("x-platform-caller")).toBe("cli");
      expect(exchange.headers.get("content-type")).toMatch(
        /^application\/json\b/,
      );
      expect(bearers()).toEqual([`Bearer ${only(github.accessTokens)}`]);
    });
  }

  test("one exchange serves all of a command's requests", async () => {
    expect((await dz(["resource", "list"])).exitCode).toBe(0);
    expect(resourceRequests()).toBeGreaterThan(1);
    expect(github.exchanges).toHaveLength(1);
    expect(new Set(bearers())).toEqual(
      new Set([`Bearer ${only(github.accessTokens)}`]),
    );
  });

  test("a 401 exchanges a new ID token and retries once", async () => {
    let refused = false;
    api.on("GET", GROUPS, () => {
      if (refused) return json(200, { value: [], nextCursor: null });
      refused = true;
      return apiError(401, "INVALID_ACCESS_TOKEN", "revoked");
    });
    expect((await dz(["group", "list"])).exitCode).toBe(0);
    expect(github.exchanges).toHaveLength(2);
    expect(new Set(github.idTokens).size).toBe(2);
    expect(bearers()).toEqual(github.accessTokens.map((t) => `Bearer ${t}`));
  });

  test("a second 401 ends the command", async () => {
    api.on("GET", GROUPS, () =>
      apiError(401, "INVALID_ACCESS_TOKEN", "revoked"),
    );
    const result = await dz(["group", "list"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("INVALID_ACCESS_TOKEN");
    expect(github.exchanges).toHaveLength(2);
    expect(resourceRequests()).toBe(2);
    expectNoTokens(result);
  });
});

describe("GitHub Actions sign-in: which source wins", () => {
  test("it comes ahead of DZ_ACCESS_TOKEN_COMMAND and DZ_CLIENT_SECRET", async () => {
    api.validTokens.add("from-command");
    const command = await TokenCommand.create(tofu.sandbox, ["from-command"]);
    const result = await dz(["group", "list"], {
      DZ_ACCESS_TOKEN_COMMAND: command.line,
    });
    expect(result.exitCode).toBe(0);
    expect(bearers()).toEqual([`Bearer ${only(github.accessTokens)}`]);
    expect(await command.runs()).toBe(0);
    expect(api.tokenRequests).toEqual([]);
  });

  test("it comes ahead of a stored session", async () => {
    expect((await login(tofu.sandbox, api)).result.exitCode).toBe(0);
    api.requests = [];
    api.tokenRequests = [];
    const result = await tofu.sandbox.run(api, ["group", "list"], {
      auth: "session",
      env: github.env(),
    });
    expect(result.exitCode).toBe(0);
    expect(bearers()).toEqual([`Bearer ${only(github.accessTokens)}`]);
    expect(api.tokenRequests).toEqual([]);
  });

  test("without DZ_GITHUB_* a job's ID token is never requested", async () => {
    const result = await dz(["group", "list"], {
      DZ_GITHUB_PROFILE: undefined,
      DZ_GITHUB_WORKSPACE: undefined,
    });
    expect(result.exitCode).toBe(0);
    expect(github.idTokenRequests).toEqual([]);
    expect(github.exchanges).toEqual([]);
    expect(api.grants("client_credentials")).toHaveLength(1);
    expect(bearers()).toEqual([`Bearer ${only(api.issuedAccess)}`]);
    expect(maskLines(result.stderr)).toEqual([]);
  });

  const misuse: Record<string, Record<string, string | undefined>> = {
    "a profile without a workspace": { DZ_GITHUB_WORKSPACE: undefined },
    "a workspace without a profile": { DZ_GITHUB_PROFILE: undefined },
    "an unknown profile": { DZ_GITHUB_PROFILE: "admin" },
    "a profile in the wrong case": { DZ_GITHUB_PROFILE: "Plan" },
    "a workspace in upper case": { DZ_GITHUB_WORKSPACE: "Web" },
    "a workspace with a slash": { DZ_GITHUB_WORKSPACE: "web/other" },
    "a one-letter workspace": { DZ_GITHUB_WORKSPACE: "w" },
    "a workspace starting with a digit": { DZ_GITHUB_WORKSPACE: "1web" },
    "a 64-character workspace": { DZ_GITHUB_WORKSPACE: "a".repeat(64) },
  };
  for (const [name, env] of Object.entries(misuse)) {
    test(`${name} is USAGE, exit 2, with no request`, async () => {
      const result = await dz(["group", "list"], env);
      expect(result.stderr).toContain("USAGE");
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe("");
      expect(github.idTokenRequests).toEqual([]);
      expect(api.requests).toEqual([]);
    });
  }

  test("dz tofu refuses the same way and starts no tofu", async () => {
    const result = await tofu.run(api, ["tofu", "plan"], {
      env: { ...github.env(), DZ_GITHUB_WORKSPACE: undefined },
    });
    expect(result.stderr).toContain("USAGE");
    expect(result.exitCode).toBe(2);
    expect(await tofu.invocations()).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  test("a 63-character workspace is accepted", async () => {
    const workspace = "a".repeat(63);
    const result = await dz(["group", "list"], {
      DZ_GITHUB_WORKSPACE: workspace,
    });
    expect(result.exitCode).toBe(0);
    expect(parseJson(only(github.exchanges).body)).toMatchObject({ workspace });
  });
});

describe("GitHub Actions sign-in: masking", () => {
  /** stderr on disk, readable at the moment a request arrives. */
  function stderrFile(): string {
    return join(tofu.sandbox.root, "stderr.log");
  }

  async function maskedSoFar(token: string): Promise<boolean> {
    const text = await Bun.file(stderrFile()).text();
    return text.split("\n").slice(0, -1).includes(maskLine(token));
  }

  test("each token is masked before it leaves and printed nowhere else", async () => {
    const early: Record<string, boolean> = {};
    github.answerExchange = async (idToken) => {
      early["ID token"] = await maskedSoFar(idToken);
      return null;
    };
    api.on("GET", GROUPS, async () => {
      early["access token"] = await maskedSoFar(only(github.accessTokens));
      return json(200, { value: [], nextCursor: null });
    });
    const result = await tofu.sandbox.run(
      api,
      ["group", "list", "-o", "json"],
      { env: github.env(), stderrFile: stderrFile() },
    );
    expect(result.exitCode).toBe(0);
    expect(early).toEqual({ "ID token": true, "access token": true });
    expect(maskLines(result.stderr)).toEqual([
      maskLine(only(github.idTokens)),
      maskLine(only(github.accessTokens)),
    ]);
    expect(parseJson(result.stdout)).toEqual({ value: [], nextCursor: null });
    expectNoTokens(result);
  });

  test("tokens renewed while tofu runs are masked before use too", async () => {
    const late: string[] = [];
    github.expiresIn = 20;
    github.answerExchange = async (idToken) => {
      if (!(await maskedSoFar(idToken))) late.push("ID token");
      return null;
    };
    api.on("GET", GROUP, async (req) => {
      const token = req.headers.get("authorization")?.slice(7) ?? "";
      if (!(await maskedSoFar(token))) late.push("access token");
      return json(200, groupFixture("web"));
    });
    const result = await tofu.withProxy(
      api,
      async (proxy) => {
        for (let i = 0; i < 3; i++) await proxy.send({ target: GROUP });
      },
      { env: github.env(), stderrFile: stderrFile() },
    );
    expect(result.exitCode).toBe(0);
    expect(github.accessTokens.length).toBeGreaterThanOrEqual(3);
    expect(late).toEqual([]);
    expect(new Set(maskLines(result.stderr))).toEqual(
      new Set([...github.idTokens, ...github.accessTokens].map(maskLine)),
    );
    expectNoTokens(result);
  });
});

describe("GitHub Actions sign-in: dz tofu", () => {
  test("tofu sees neither the job's ID token variables nor DZ_GITHUB_*", async () => {
    const result = await tofu.run(api, ["tofu", "plan"], {
      env: { ...github.env("apply"), GITHUB_SHA: "abc" },
    });
    expect(result.exitCode).toBe(0);
    const runs = await tofu.invocations();
    expect(runs).toHaveLength(2);
    for (const { env, args, files } of runs) {
      expect(
        Object.keys(env).filter((name) =>
          /^(ACTIONS_ID_TOKEN_|DZ_GITHUB_)/.test(name),
        ),
      ).toEqual([]);
      expect(env.GITHUB_SHA).toBe("abc");
      const seen = JSON.stringify({ env, args, files });
      expect(seen).not.toContain(REQUEST_TOKEN);
      for (const token of [...github.idTokens, ...github.accessTokens]) {
        expect(seen).not.toContain(token);
      }
    }
  });

  test("with another source tofu keeps the job's ID token variables", async () => {
    const env = github.env();
    const result = await tofu.run(api, ["tofu", "plan"], {
      env: {
        ...env,
        DZ_GITHUB_PROFILE: undefined,
        DZ_GITHUB_WORKSPACE: undefined,
      },
    });
    expect(result.exitCode).toBe(0);
    for (const run of await tofu.invocations()) {
      expect(run.env.ACTIONS_ID_TOKEN_REQUEST_URL).toBe(
        env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "",
      );
      expect(run.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN).toBe(REQUEST_TOKEN);
    }
  });

  test("a token with more than 30 s left is reused", async () => {
    github.expiresIn = 60;
    await tofu.withProxy(
      api,
      async (proxy) => {
        for (let i = 0; i < 4; i++) {
          expect((await proxy.send({ target: GROUP })).status).toBe(200);
        }
      },
      { env: github.env() },
    );
    expect(github.exchanges).toHaveLength(1);
    expect(new Set(bearers())).toEqual(
      new Set([`Bearer ${only(github.accessTokens)}`]),
    );
  });

  test("within 30 s of expiry every use exchanges a new ID token", async () => {
    github.expiresIn = 25;
    await tofu.withProxy(
      api,
      async (proxy) => {
        const before = github.exchanges.length;
        for (let i = 0; i < 3; i++) {
          expect((await proxy.send({ target: GROUP })).status).toBe(200);
        }
        expect(github.exchanges).toHaveLength(before + 3);
        expect(bearers()).toEqual(
          github.accessTokens.slice(-3).map((token) => `Bearer ${token}`),
        );
      },
      { env: github.env() },
    );
    expect(github.idTokenRequests).toHaveLength(github.exchanges.length);
    expect(new Set(github.idTokens).size).toBe(github.exchanges.length);
  });

  test("concurrent requests share one renewal", async () => {
    github.expiresIn = 20;
    await tofu.withProxy(
      api,
      async (proxy) => {
        github.expiresIn = 900;
        github.answerExchange = async () => {
          await Bun.sleep(150);
          return null;
        };
        const before = github.exchanges.length;
        const answers = await Promise.all(
          Array.from({ length: 8 }, () => proxy.send({ target: GROUP })),
        );
        expect(answers.map((a) => a.status)).toEqual(Array(8).fill(200));
        expect(github.exchanges).toHaveLength(before + 1);
        expect(github.idTokenRequests).toHaveLength(before + 1);
        expect(new Set(bearers())).toEqual(
          new Set([`Bearer ${github.accessTokens.at(-1)}`]),
        );
      },
      { env: github.env() },
    );
  });

  test("concurrent 401s share one renewal", async () => {
    await tofu.withProxy(
      api,
      async (proxy) => {
        api.validTokens.clear();
        const before = github.exchanges.length;
        const answers = await Promise.all(
          Array.from({ length: 6 }, () => proxy.send({ target: GROUP })),
        );
        expect(answers.map((a) => a.status)).toEqual(Array(6).fill(200));
        expect(github.exchanges).toHaveLength(before + 1);
      },
      { env: github.env() },
    );
  });

  test("a 401 after the replay is passed on", async () => {
    await tofu.withProxy(
      api,
      async (proxy) => {
        const before = github.exchanges.length;
        api.rejectAll = true;
        expect((await proxy.send({ target: GROUP })).status).toBe(401);
        expect(github.exchanges).toHaveLength(before + 1);
        expect(resourceRequests()).toBe(2);
      },
      { env: github.env() },
    );
  });

  test("a renewal refused mid-run shows its code but no token, to tofu or the log", async () => {
    github.expiresIn = 20;
    let idToken = "";
    const result = await tofu.withProxy(
      api,
      async (proxy) => {
        github.answerExchange = (token) => {
          idToken = token;
          return apiError(403, "GITHUB_CLAIMS_REFUSED", `Refused: ${token}`);
        };
        const answer = await proxy.send({ target: GROUP });
        expect(answer.status).toBeGreaterThanOrEqual(400);
        expect(idToken).not.toBe("");
        expect(answer.text).not.toContain(idToken);
      },
      { env: github.env() },
    );
    expect(withoutMasks(result.stderr)).toContain("GITHUB_CLAIMS_REFUSED");
    expectNoTokens(result);
  });
});

describe("GitHub Actions sign-in: errors", () => {
  for (const missing of [
    "ACTIONS_ID_TOKEN_REQUEST_URL",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  ]) {
    test(`no ${missing} is GITHUB_ID_TOKEN_UNAVAILABLE and names the permission`, async () => {
      const result = await dz(["group", "list"], { [missing]: undefined });
      expectFailure(result, "GITHUB_ID_TOKEN_UNAVAILABLE");
      expect(result.stderr).toContain("id-token: write");
      expect(github.idTokenRequests).toEqual([]);
      expect(github.exchanges).toEqual([]);
    });
  }

  const idTokenAnswers: Record<string, () => Response> = {
    "a 403": () => json(403, { message: "Resource not accessible" }),
    "a 500 carrying a value": () => json(500, { value: "x.y.z" }),
    "a redirect": () =>
      new Response(null, { status: 302, headers: { Location: "/elsewhere" } }),
    "an answer without a value": () => json(200, { count: 0 }),
    "an empty value": () => json(200, { value: "" }),
    "a null value": () => json(200, { value: null }),
    "an answer that is not JSON": () => new Response("<html>hi</html>"),
  };
  for (const [name, answer] of Object.entries(idTokenAnswers)) {
    test(`${name} from GitHub is GITHUB_ID_TOKEN_FAILED`, async () => {
      github.answerIdToken = answer;
      expectFailure(await dz(["group", "list"]), "GITHUB_ID_TOKEN_FAILED");
      expect(github.exchanges).toEqual([]);
    });
  }

  test("an unreachable GitHub ends the command before any exchange", async () => {
    github.stop();
    const result = await dz(["group", "list"]);
    expectFailure(result, "GITHUB_ID_TOKEN_FAILED");
    expect(github.exchanges).toEqual([]);
  });

  const refusals: [number, string][] = [
    [400, "INVALID_INPUT"],
    [401, "INVALID_OIDC_TOKEN"],
    [403, "GITHUB_CLAIMS_REFUSED"],
    [404, "UNKNOWN_WORKSPACE"],
    [409, "OIDC_TOKEN_REPLAYED"],
    [503, "OIDC_KEYS_UNAVAILABLE"],
  ];
  for (const [status, code] of refusals) {
    test(`the API's ${status} ${code} is reported as it is`, async () => {
      github.answerExchange = () => apiError(status, code, "Not this job");
      const result = await dz(["group", "list"]);
      expectFailure(result, code);
      expect(result.stderr).toContain(errorLine(code, "Not this job"));
    });
  }

  test("an ID token quoted by the refusal is redacted", async () => {
    github.answerExchange = (token) =>
      apiError(403, "GITHUB_CLAIMS_REFUSED", `Bad ${token} and ${token}!`);
    for (const format of ["table", "json"]) {
      const result = await dz(["group", "list", "-o", format]);
      expectFailure(result, "GITHUB_CLAIMS_REFUSED");
      expect(withoutMasks(result.stderr)).toMatch(/Bad .* and .*!/);
    }
  });

  const exchangeAnswers: Record<string, (idToken: string) => Response> = {
    "a 500 that is not JSON": (token) =>
      new Response(`stack: ${token}`, { status: 500 }),
    "a 502 with a string error": (token) => json(502, { error: token }),
    "a redirect": () =>
      new Response(null, {
        status: 307,
        headers: { Location: `${api.url}/moved` },
      }),
    "a 200 that is not JSON": (token) => new Response(`hello ${token}`),
    "a 200 with an empty object": () => json(200, {}),
    "a 200 without an expiry": () =>
      json(200, { accessToken: "dzg_abc", tokenType: "Bearer" }),
    "a 200 with another kind of token": () =>
      json(200, { ...github.grant(), accessToken: "eyJ.other.token" }),
  };
  for (const [name, answer] of Object.entries(exchangeAnswers)) {
    test(`${name} from the exchange is GITHUB_EXCHANGE_FAILED`, async () => {
      github.answerExchange = answer;
      expectFailure(await dz(["group", "list"]), "GITHUB_EXCHANGE_FAILED");
      expect(api.requests.some((r) => r.path === "/moved")).toBe(false);
    });
  }

  test("an unreachable API is GITHUB_EXCHANGE_FAILED", async () => {
    const gone = Bun.serve({ port: 0, fetch: () => new Response("") });
    const url = `http://127.0.0.1:${gone.port}`;
    await gone.stop(true);
    const result = await dz(["group", "list"], { DZ_API_URL: url });
    expectFailure(result, "GITHUB_EXCHANGE_FAILED");
    expect(github.idTokens).toHaveLength(1);
  });

  test("dz tofu fails the same way and starts no tofu", async () => {
    github.answerExchange = () =>
      apiError(403, "GITHUB_CLAIMS_REFUSED", "Not this job");
    const result = await tofu.run(api, ["tofu", "plan"], {
      env: github.env(),
    });
    expectFailure(result, "GITHUB_CLAIMS_REFUSED");
    expect(await tofu.invocations()).toEqual([]);
  });
});

test("a job deploys a commit and waits, on tokens that keep expiring", async () => {
  const id = "5b0c8a52-6f0e-4a4e-9d55-0f3a1c2b4d6e";
  const site = `${GROUPS}/prod/providers/Deniz.Web/sites/web`;
  const sha = "89abcdef0123456789abcdef0123456789abcdef";
  const steps = [
    deploymentFixture(id, { gitSha: sha }),
    deploymentFixture(id, { gitSha: sha, status: "building" }),
    deploymentFixture(id, { gitSha: sha, status: "ready", terminal: true }),
  ];
  const last = steps.at(-1);
  api.on("POST", `${site}/deploy`, () =>
    json(200, { deploymentId: id, reused: false }),
  );
  api.on("GET", `${PREFIX}/deployments/${id}`, () =>
    json(200, steps.shift() ?? last, { "Retry-After": "0" }),
  );
  github.expiresIn = 20;
  const result = await dz(
    ["site", "deploy", "web", "-g", "prod", "--sha", sha, "--wait"].concat([
      "-o",
      "json",
    ]),
    { DZ_GITHUB_PROFILE: "apply" },
  );
  expect(result.exitCode).toBe(0);
  expect(parseJson(result.stdout)).toEqual(last);
  const used = api
    .platform()
    .filter((r) => r.path !== GITHUB_TOKEN_EXCHANGE_PATH)
    .map((r) => r.headers.get("authorization"));
  expect(used).toHaveLength(4);
  expect(new Set(used).size).toBe(4);
  expectNoTokens(result);
});
