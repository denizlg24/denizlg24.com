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
import { connect, createServer, type Socket } from "node:net";
import type { DeploymentFeedItem } from "@repo/schemas/platform";

import { deploymentFixture, groupFixture, siteFixture } from "./fixtures";
import {
  apiError,
  bodyOf,
  type DzResult,
  errorLine,
  FakeApi,
  json,
  only,
  PREFIX,
  parseJson,
  type RunOptions,
  Sandbox,
} from "./harness";

setDefaultTimeout(40_000);

const ID = "0c0e0000-0001-4000-8000-000000000001";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const DEPLOY = "/resourceGroups/prod/providers/Deniz.Web/sites/web/deploy";
const NOW = { "Retry-After": "0" };

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("prod"));
  api.addResource(siteFixture("prod", "web"));
  deployAnswers(false);
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

function deployAnswers(reused: boolean): void {
  api.on("POST", `${PREFIX}${DEPLOY}`, () =>
    json(200, { deploymentId: ID, reused }),
  );
}

type Poll = Partial<DeploymentFeedItem> | (() => Response | Promise<Response>);

/** What each poll answers in turn; the last answer repeats. */
function polls(
  plan: Poll[],
  headers: Record<string, string> = NOW,
): { at: number[] } {
  const seen: { at: number[] } = { at: [] };
  api.on("GET", `${PREFIX}/deployments/${ID}`, () => {
    const step = plan[Math.min(seen.at.length, plan.length - 1)];
    seen.at.push(performance.now());
    return typeof step === "function"
      ? step()
      : json(200, deploymentFixture(ID, step), headers);
  });
  return seen;
}

async function deploy(
  args: string[] = [],
  options: RunOptions = {},
): Promise<DzResult> {
  return await sandbox.run(
    api,
    ["site", "deploy", "web", "-g", "prod", ...args],
    { timeoutMs: 38_000, ...options },
  );
}

function sentBody(): unknown {
  return bodyOf(only(api.platform("POST", DEPLOY)));
}

function progress(result: DzResult): string[] {
  return result.stderr.split("\n").filter((line) => line.startsWith(`${ID}:`));
}

/** The table's rows as whitespace-separated cells, header first. */
function table(result: DzResult): string[][] {
  return result.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.trim().split(/\s+/));
}

const READY = {
  status: "ready",
  terminal: true,
  readyAt: "2026-12-01T10:04:00.000Z",
} as const;

describe("site deploy: the request", () => {
  const requests: [string, string[], unknown][] = [
    ["no flags sends an empty object", [], {}],
    ["--sha sends the sha", ["--sha", SHA], { sha: SHA }],
    [
      "an upper case sha is lowercased",
      ["--sha", SHA.toUpperCase()],
      { sha: SHA },
    ],
    [
      "--force is sent with the sha",
      ["--sha", SHA, "--force"],
      { sha: SHA, force: true },
    ],
    [
      "--reuse-live is sent with the sha",
      ["--reuse-live", "--sha", SHA],
      { sha: SHA, reuseLive: true },
    ],
    [
      "--force and --reuse-live are both sent",
      ["--sha", SHA, "--force", "--reuse-live"],
      { sha: SHA, force: true, reuseLive: true },
    ],
  ];
  for (const [name, args, body] of requests) {
    test(name, async () => {
      expect((await deploy(args)).exitCode).toBe(0);
      expect(sentBody()).toEqual(body);
      expect(api.writes()).toHaveLength(1);
    });
  }

  const misuse: Record<string, string[]> = {
    "--force without --sha": ["--force"],
    "--reuse-live without --sha": ["--reuse-live"],
    "--force without --sha when waiting": ["--force", "--wait"],
    "a short sha": ["--sha", SHA.slice(0, 7)],
    "a 39-character sha": ["--sha", SHA.slice(1)],
    "a 41-character sha": ["--sha", `${SHA}0`],
    "a sha that is not hex": ["--sha", "g".repeat(40)],
    "a branch name as the sha": ["--sha", "main"],
    "an empty sha": ["--sha", ""],
    "a sha with a newline": ["--sha", `${SHA}\n`],
    "an extra argument": ["extra"],
    "a ref": ["--ref", "main"],
  };
  for (const [name, args] of Object.entries(misuse)) {
    test(`${name} is USAGE, exit 2, with no request`, async () => {
      const result = await deploy(args);
      expect(result.stderr).toContain("USAGE");
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe("");
      expect(api.requests).toEqual([]);
    });
  }

  test("a refusal is reported and exits 1", async () => {
    api.on("POST", `${PREFIX}${DEPLOY}`, () =>
      apiError(409, "TARGET_PAUSED", "The site is paused"),
    );
    polls([READY]);
    const result = await deploy(["--wait"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      errorLine("TARGET_PAUSED", "The site is paused"),
    );
    expect(result.stdout).toBe("");
    expect(api.platform("GET")).toEqual([]);
  });

  test("a 503 on the deploy itself is not retried", async () => {
    api.on("POST", `${PREFIX}${DEPLOY}`, () =>
      json(503, { error: { code: "BUSY", message: "Try later" } }, NOW),
    );
    const result = await deploy(["--wait"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("BUSY");
    expect(api.platform("POST", DEPLOY)).toHaveLength(1);
  });
});

describe("site deploy without --wait", () => {
  for (const reused of [false, true]) {
    test(`prints the deployment, reused ${reused}, and does not poll`, async () => {
      deployAnswers(reused);
      polls([READY]);
      const asJson = await deploy(["-o", "json"]);
      expect(asJson.exitCode).toBe(0);
      expect(parseJson(asJson.stdout)).toEqual({ deploymentId: ID, reused });

      const asTable = await deploy();
      expect(asTable.exitCode).toBe(0);
      const [header, row, ...rest] = table(asTable);
      expect(header).toEqual(["DEPLOYMENT", "REUSED"]);
      expect(row?.[0]).toBe(ID);
      expect(rest).toEqual([]);
      expect(api.platform("GET")).toEqual([]);
    });
  }

  test("the table tells a reused deployment from a new one", async () => {
    const fresh = await deploy();
    deployAnswers(true);
    const reused = await deploy();
    expect(reused.stdout).not.toBe(fresh.stdout);
  });
});

describe("site deploy --wait", () => {
  test("prints each status or phase change once, then the deployment", async () => {
    const seen = polls([
      { status: "queued" },
      { status: "queued" },
      { status: "building", phase: "cloning" },
      { status: "building", phase: "building" },
      { status: "building", phase: "building" },
      { status: "deploying", phase: "building" },
      { status: "deploying", phase: "health-check" },
      { status: "deploying" },
      { ...READY, phase: "backing-up" },
    ]);
    const result = await deploy(["--sha", SHA, "--wait"]);
    expect(result.exitCode).toBe(0);
    expect(progress(result)).toEqual([
      `${ID}: queued`,
      `${ID}: building (cloning)`,
      `${ID}: building (building)`,
      `${ID}: deploying (building)`,
      `${ID}: deploying (health-check)`,
      `${ID}: deploying`,
      `${ID}: ready (backing-up)`,
    ]);
    expect(seen.at).toHaveLength(9);
    const [header, row, ...rest] = table(result);
    expect(header).toEqual(["DEPLOYMENT", "STATUS", "SHA", "HOSTNAME"]);
    expect(row?.[0]).toBe(ID);
    expect(row?.[1]).toBe("ready");
    expect(SHA.startsWith(row?.[2] ?? "missing")).toBe(true);
    expect(row?.[2]?.length).toBeGreaterThanOrEqual(7);
    expect(row?.[3]).toBe("web.example.com");
    expect(rest).toEqual([]);
  });

  test("-o json prints only the deployment on stdout", async () => {
    polls([{ status: "building", phase: "starting" }, READY]);
    const result = await deploy(["--wait", "-o", "json"]);
    expect(result.exitCode).toBe(0);
    expect(parseJson(result.stdout)).toEqual(deploymentFixture(ID, READY));
    expect(progress(result)).toEqual([
      `${ID}: building (starting)`,
      `${ID}: ready`,
    ]);
  });

  test("a reused deployment already ready takes one poll", async () => {
    deployAnswers(true);
    const seen = polls([READY], {});
    const result = await deploy(["--sha", SHA, "--reuse-live", "--wait"]);
    expect(result.exitCode).toBe(0);
    expect(seen.at).toHaveLength(1);
  });

  test("a failed deployment reports its failure and prints nothing", async () => {
    polls([
      { status: "building" },
      {
        status: "failed",
        terminal: true,
        failure: {
          code: "health_check_failed",
          message: "The health check never passed",
        },
      },
    ]);
    for (const format of ["table", "json"]) {
      const result = await deploy(["--wait", "-o", format]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("health_check_failed");
      expect(result.stderr).toContain("The health check never passed");
    }
  });

  for (const status of [
    "failed",
    "cancelled",
    "superseded",
    "interrupted",
  ] as const) {
    const code = `DEPLOYMENT_${status.toUpperCase()}`;
    test(`${status} without a failure is ${code}`, async () => {
      polls([{ status, terminal: true }]);
      const result = await deploy(["--wait"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(code);
      expect(result.stdout).toBe("");
    });
  }
});

describe("site deploy --wait: the polling interval", () => {
  function gap(seen: { at: number[] }): number {
    const [first = 0, second = 0] = seen.at;
    expect(seen.at).toHaveLength(2);
    return (second - first) / 1000;
  }

  test("is 3 s without Retry-After", async () => {
    const seen = polls([{ status: "building" }, READY], {});
    expect((await deploy(["--wait"])).exitCode).toBe(0);
    expect(gap(seen)).toBeGreaterThan(2.8);
    expect(gap(seen)).toBeLessThan(5);
  });

  test("is Retry-After when given", async () => {
    const seen = polls([{ status: "building" }, READY], { "Retry-After": "1" });
    expect((await deploy(["--wait"])).exitCode).toBe(0);
    expect(gap(seen)).toBeGreaterThan(0.8);
    expect(gap(seen)).toBeLessThan(2.5);
  });

  test("Retry-After: 0 polls again at once", async () => {
    const seen = polls([{ status: "building" }, READY], { "Retry-After": "0" });
    expect((await deploy(["--wait"])).exitCode).toBe(0);
    expect(gap(seen)).toBeLessThan(1.5);
  });

  test("is never more than 10 s", async () => {
    const seen = polls([{ status: "building" }, READY], {
      "Retry-After": "60",
    });
    expect((await deploy(["--wait"])).exitCode).toBe(0);
    expect(gap(seen)).toBeGreaterThan(9.5);
    expect(gap(seen)).toBeLessThan(13);
  });
});

/** A TCP hop in front of the API that can cut every open connection. */
async function relay(): Promise<{
  url: string;
  cut: () => void;
  close: () => void;
}> {
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(new URL(api.url).port), "127.0.0.1");
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the relay has no port");
  }
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    url: `http://127.0.0.1:${address.port}`,
    cut,
    close: () => {
      server.close();
      cut();
    },
  };
}

describe("site deploy --wait: errors while polling", () => {
  test("429 and 5xx are retried", async () => {
    const failing = [429, 500, 502, 503, 504].map(
      (status) => () =>
        json(status, { error: { code: "BUSY", message: "Try later" } }, NOW),
    );
    const seen = polls([
      { status: "building" },
      ...failing,
      () =>
        new Response("<html>bad gateway</html>", { status: 502, headers: NOW }),
      READY,
    ]);
    const result = await deploy(["--wait"]);
    expect(result.exitCode).toBe(0);
    expect(seen.at).toHaveLength(8);
    expect(progress(result)).toEqual([`${ID}: building`, `${ID}: ready`]);
  });

  test("a dropped connection is retried", async () => {
    const hop = await relay();
    try {
      const drop = async () => {
        hop.cut();
        return json(200, deploymentFixture(ID));
      };
      const seen = polls([{ status: "building" }, drop, drop, READY]);
      const result = await deploy(["--wait", "-o", "json"], {
        env: { DZ_API_URL: hop.url, DZ_ISSUER: `${api.url}/api/auth` },
      });
      expect(result.stderr).toContain(`${ID}: ready`);
      expect(result.exitCode).toBe(0);
      expect(seen.at).toHaveLength(4);
      expect(parseJson(result.stdout)).toEqual(deploymentFixture(ID, READY));
      expect(api.platform("POST", DEPLOY)).toHaveLength(1);
    } finally {
      hop.close();
    }
  });

  for (const [status, code] of [
    [400, "INVALID_INPUT"],
    [403, "GITHUB_TOKEN_FORBIDDEN"],
    [404, "DEPLOYMENT_NOT_FOUND"],
  ] as const) {
    test(`a ${status} ends the command`, async () => {
      const seen = polls([
        { status: "building" },
        () => apiError(status, code, "No such luck"),
        READY,
      ]);
      const result = await deploy(["--wait"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(errorLine(code, "No such luck"));
      expect(result.stdout).toBe("");
      expect(seen.at).toHaveLength(2);
    });
  }
});

describe("site deploy --wait --timeout", () => {
  async function timesOut(): Promise<void> {
    const started = performance.now();
    const result = await deploy(["--wait", "--timeout", "1"]);
    const seconds = (performance.now() - started) / 1000;
    expect(result.stderr).toContain("DEPLOY_TIMEOUT");
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(seconds).toBeGreaterThan(0.9);
    expect(seconds).toBeLessThan(5);
  }

  test("gives up on a deployment that never ends", async () => {
    polls([{ status: "building" }]);
    await timesOut();
  });

  test("does not sit out a longer Retry-After", async () => {
    polls([{ status: "building" }], { "Retry-After": "10" });
    await timesOut();
  });

  test("ends retries of a failing API", async () => {
    polls([() => json(503, { error: { code: "BUSY", message: "No" } }, NOW)]);
    await timesOut();
  });

  test("ends a poll that is never answered", async () => {
    polls([
      { status: "building" },
      async () => {
        await Bun.sleep(8_000);
        return json(200, deploymentFixture(ID, READY));
      },
    ]);
    await timesOut();
  });
});
