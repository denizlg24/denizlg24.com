import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResourceChange } from "./terraform-plan-guard";
import {
  type Ancestry,
  type ApplyDecision,
  decideApply,
  destroyFirstDeployments,
  type RecordedCommit,
  recordedCommits,
} from "./terraform-supersede";

const SECRET = "hunter2secret";
const DEPLOYMENT = "deniz_site_deployment";
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "0123456789abcdef0123456789abcdef01234567";

const resource = (address: string, type: string, commit?: unknown) => ({
  address,
  mode: "managed",
  type,
  name: "web",
  values: {
    id: "dep-1",
    status: "ready",
    hostname: SECRET,
    ...(commit === undefined ? {} : { commit_sha: commit }),
  },
  sensitive_values: {},
});

const deployment = (commit?: unknown) =>
  resource("deniz_site_deployment.web", DEPLOYMENT, commit);

const stateOf = (
  resources: ReturnType<typeof resource>[],
  childModules: unknown[] = [],
) => ({
  format_version: "1.0",
  terraform_version: "1.12.5",
  values: { root_module: { resources, child_modules: childModules } },
});

describe("recordedCommits", () => {
  it("returns the commit of a deployment", () => {
    expect(recordedCommits(stateOf([deployment(C)]))).toEqual([C]);
  });

  it("lowercases a commit", () => {
    expect(recordedCommits(stateOf([deployment(C.toUpperCase())]))).toEqual([
      C,
    ]);
  });

  it("returns one entry per deployment in the root and every child module", () => {
    const state = stateOf(
      [deployment(A), resource("deniz_site.web", "deniz_site", C)],
      [
        {
          address: "module.api",
          resources: [
            resource("module.api.deniz_site_deployment.web", DEPLOYMENT, B),
          ],
          child_modules: [
            {
              address: "module.api.module.worker",
              resources: [
                resource(
                  "module.api.module.worker.deniz_site_deployment.web",
                  DEPLOYMENT,
                  B,
                ),
              ],
            },
          ],
        },
        { address: "module.empty" },
      ],
    );
    expect(recordedCommits(state).sort()).toEqual([A, B, B]);
  });

  it("ignores the commit_sha of other types", () => {
    expect(
      recordedCommits(
        stateOf([
          resource("deniz_site.web", "deniz_site", A),
          resource("deniz_site_deployment_hook.a", `${DEPLOYMENT}_hook`, A),
        ]),
      ),
    ).toEqual([]);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["39 characters", "a".repeat(39)],
    ["41 characters", "a".repeat(41)],
    ["a sha-256", "a".repeat(64)],
    ["not hex", "g".repeat(40)],
    ["a branch", "main"],
    ["padded", ` ${A}`],
    ["newline-terminated", `${A}\n`],
    ["a number", 1234567890],
    ["a list", [A]],
  ])("records null for a commit_sha that is %s", (_, commit) => {
    expect(recordedCommits(stateOf([deployment(commit)]))).toEqual([null]);
  });

  it("keeps the entry of a bad commit beside a good one", () => {
    const commits = recordedCommits(
      stateOf([deployment("main"), deployment(A)]),
    );
    expect(commits).toHaveLength(2);
    expect(commits).toContain(null);
    expect(commits).toContain(A);
  });

  it("returns none for an empty state", () => {
    expect(recordedCommits({ format_version: "1.0" })).toEqual([]);
    expect(recordedCommits(stateOf([]))).toEqual([]);
    expect(
      recordedCommits({ format_version: "1.0", values: { root_module: {} } }),
    ).toEqual([]);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a list", []],
    ["a string", "state"],
    ["a number", 3],
    ["an empty object", {}],
    [
      "a state without format_version",
      { values: { root_module: { resources: [] } } },
    ],
  ])("refuses %s", (_, state) => {
    expect(() => recordedCommits(state)).toThrow();
  });
});

describe("decideApply", () => {
  const ancestries: Ancestry[] = ["ancestor", "not-ancestor", "unknown"];
  const entries: RecordedCommit[] = [A, B, null].flatMap((sha) =>
    ancestries.map((ancestry) => ({ sha, ancestry })),
  );
  const action = (recorded: RecordedCommit[]) =>
    decideApply(A, recorded).action;

  /** The rules as specified, for the candidate A. */
  const expected = (recorded: RecordedCommit[]): ApplyDecision["action"] => {
    const others = recorded.filter(({ sha }) => sha !== A);
    if (others.some((r) => r.sha === null || r.ancestry === "unknown")) {
      return "refuse";
    }
    return others.some((r) => r.ancestry === "ancestor") ? "skip" : "apply";
  };

  it("applies when nothing is recorded", () => {
    expect(action([])).toBe("apply");
  });

  it.each(ancestries)(
    "applies the commit already recorded when its ancestry is %s",
    (ancestry) => {
      expect(action([{ sha: A, ancestry }])).toBe("apply");
    },
  );

  it.each(ancestries)("refuses a null sha whose ancestry is %s", (ancestry) => {
    expect(action([{ sha: null, ancestry }])).toBe("refuse");
  });

  it("refuses when the ancestry is unknown", () => {
    expect(action([{ sha: B, ancestry: "unknown" }])).toBe("refuse");
  });

  it("skips an ancestor of the recorded commit", () => {
    expect(action([{ sha: B, ancestry: "ancestor" }])).toBe("skip");
  });

  it("applies over a commit the candidate is not an ancestor of", () => {
    expect(action([{ sha: B, ancestry: "not-ancestor" }])).toBe("apply");
  });

  it("lets refuse win over skip in either order", () => {
    const older: RecordedCommit = { sha: B, ancestry: "ancestor" };
    for (const blocker of [
      { sha: null, ancestry: "not-ancestor" },
      { sha: C, ancestry: "unknown" },
    ] satisfies RecordedCommit[]) {
      expect(action([older, blocker])).toBe("refuse");
      expect(action([blocker, older])).toBe("refuse");
    }
  });

  it("does not let the candidate's own entry hide another", () => {
    const own: RecordedCommit = { sha: A, ancestry: "ancestor" };
    expect(action([own, { sha: B, ancestry: "ancestor" }])).toBe("skip");
    expect(action([own, { sha: null, ancestry: "unknown" }])).toBe("refuse");
  });

  it("follows the rules for every combination of up to three entries", () => {
    const sets = [
      ...entries.map((x) => [x]),
      ...entries.flatMap((x) => entries.map((y) => [x, y])),
      ...entries.flatMap((x) =>
        entries.flatMap((y) => entries.map((z) => [x, y, z])),
      ),
    ];
    const wrong = sets.filter((set) => action(set) !== expected(set));
    expect(wrong).toEqual([]);
  });

  it("always says something", () => {
    for (const recorded of [[], ...entries.map((entry) => [entry])]) {
      expect(decideApply(A, recorded).summary.trim()).not.toBe("");
    }
  });
});

describe("destroyFirstDeployments", () => {
  const change = (
    actions: string[],
    address = "deniz_site_deployment.web",
    type = DEPLOYMENT,
  ): ResourceChange => ({ address, type, actions });

  it("returns a deployment replaced destroy-first", () => {
    expect(destroyFirstDeployments([change(["delete", "create"])])).toEqual([
      "deniz_site_deployment.web",
    ]);
  });

  it.each([
    [["create", "delete"]],
    [["delete"]],
    [["create"]],
    [["update"]],
    [["forget"]],
    [["no-op"]],
  ])("leaves out a deployment with the actions %j", (actions) => {
    expect(destroyFirstDeployments([change(actions)])).toEqual([]);
  });

  it("leaves out other types, whatever their address", () => {
    expect(
      destroyFirstDeployments([
        change(["delete", "create"], "deniz_redis.cache", "deniz_redis"),
        change(["delete", "create"], "deniz_site.deniz_site_deployment", "x"),
      ]),
    ).toEqual([]);
  });

  it("returns none without changes", () => {
    expect(destroyFirstDeployments([])).toEqual([]);
  });

  it("finds every one in a mixed plan, child modules included", () => {
    const nested = 'module.api["eu"].deniz_site_deployment.web';
    expect(
      destroyFirstDeployments([
        change(["create", "delete"], "deniz_site_deployment.safe"),
        change(["delete", "create"], nested),
        change(["delete", "create"], "deniz_redis.cache", "deniz_redis"),
        change(["delete", "create"]),
      ]).sort(),
    ).toEqual(["deniz_site_deployment.web", nested]);
  });
});

describe("terraform-supersede CLI", () => {
  const MISSING = "deadbeef".repeat(5);
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
  };
  let directory: string;
  let repo: string;
  /** first -> second -> third, and side branching off second. */
  let first: string;
  let second: string;
  let third: string;
  let side: string;

  const git = (cwd: string, ...args: string[]) => {
    const config = [
      "user.name=test",
      "user.email=test@example.com",
      "commit.gpgsign=false",
      "core.hooksPath=/dev/null",
    ].flatMap((setting) => ["-c", setting]);
    const result = Bun.spawnSync(["git", ...config, ...args], { cwd, env });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };

  const commit = (message: string) => {
    git(repo, "commit", "--quiet", "--allow-empty", "-m", message);
    return git(repo, "rev-parse", "HEAD");
  };

  const file = (name: string, content: unknown) => {
    const path = join(directory, name);
    writeFileSync(
      path,
      typeof content === "string" ? content : JSON.stringify(content),
    );
    return path;
  };

  const cliIn = (cwd: string, args: string[]) => {
    const script = join(import.meta.dir, "terraform-supersede.ts");
    const result = Bun.spawnSync([process.execPath, script, ...args], {
      cwd,
      env,
    });
    return {
      exitCode: result.exitCode,
      output: result.stdout.toString() + result.stderr.toString(),
    };
  };

  const cli = (...args: string[]) => cliIn(repo, args);

  const state = (candidate: string, ...recorded: unknown[]) =>
    cli(
      "state",
      file("state.json", stateOf(recorded.map((sha) => deployment(sha)))),
      candidate,
    );

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "terraform-supersede-"));
    repo = join(directory, "repo");
    mkdirSync(repo);
    git(repo, "init", "--quiet", "--initial-branch=main");
    first = commit("first");
    second = commit("second");
    third = commit("third");
    git(repo, "checkout", "--quiet", "-b", "side", second);
    side = commit("side");
    git(repo, "checkout", "--quiet", "main");
  });

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("applies when the state records no deployment", () => {
    const path = file("fresh.json", { format_version: "1.0" });
    expect(cli("state", path, second).exitCode).toBe(0);
    expect(state(second).exitCode).toBe(0);
  });

  it("applies a newer commit over an older one", () => {
    expect(state(third, first).exitCode).toBe(0);
    expect(state(third, first, second).exitCode).toBe(0);
  });

  it("applies the recorded commit again", () => {
    expect(state(second, second).exitCode).toBe(0);
  });

  it("applies over a commit on a diverged branch", () => {
    expect(state(third, side).exitCode).toBe(0);
  });

  it("exits 3 for a commit older than the recorded one", () => {
    expect(state(first, second).exitCode).toBe(3);
    expect(state(first, third).exitCode).toBe(3);
    expect(state(second, side).exitCode).toBe(3);
  });

  it("exits 3 when any one deployment is newer", () => {
    expect(state(second, first, second, third).exitCode).toBe(3);
  });

  it("sees the newer deployment of a child module", () => {
    const path = file(
      "nested.json",
      stateOf(
        [deployment(first)],
        [
          {
            address: "module.api",
            resources: [
              resource(
                "module.api.deniz_site_deployment.web",
                DEPLOYMENT,
                third,
              ),
            ],
          },
        ],
      ),
    );
    expect(cli("state", path, second).exitCode).toBe(3);
  });

  it("compares an uppercase recorded commit", () => {
    expect(state(third, third.toUpperCase()).exitCode).toBe(0);
    expect(state(second, third.toUpperCase()).exitCode).toBe(3);
  });

  it("exits 1 when git lacks the recorded commit", () => {
    expect(state(third, MISSING).exitCode).toBe(1);
    expect(state(first, third, MISSING).exitCode).toBe(1);
  });

  it("exits 1 when git lacks the candidate", () => {
    expect(state(MISSING, third).exitCode).toBe(1);
  });

  it("does not need git for the recorded commit itself", () => {
    expect(state(MISSING, MISSING).exitCode).toBe(0);
  });

  it("exits 1 when the recorded id is not a commit", () => {
    expect(state(third, git(repo, "rev-parse", "HEAD^{tree}")).exitCode).toBe(
      1,
    );
  });

  it("exits 1 outside a git repository", () => {
    const path = file("outside.json", stateOf([deployment(first)]));
    expect(cliIn(directory, ["state", path, third]).exitCode).toBe(1);
  });

  it("does not apply an older commit from a clone too shallow to tell", () => {
    const clone = join(directory, "shallow");
    git(repo, "config", "uploadpack.allowAnySHA1InWant", "true");
    git(directory, "clone", "--quiet", "--depth=1", `file://${repo}`, clone);
    git(clone, "fetch", "--quiet", "--depth=1", "origin", second);
    const path = file("shallow.json", stateOf([deployment(third)]));
    expect(cliIn(clone, ["state", path, second]).exitCode).not.toBe(0);
  });

  it("exits 1 for an unusable commit_sha without printing it", () => {
    const { exitCode, output } = state(third, SECRET);
    expect(exitCode).toBe(1);
    expect(output).not.toContain(SECRET);
  });

  it("prints the summary of its decision and no other state value", () => {
    const cases: [string, RecordedCommit][] = [
      [third, { sha: first, ancestry: "not-ancestor" }],
      [first, { sha: third, ancestry: "ancestor" }],
      [third, { sha: MISSING, ancestry: "unknown" }],
    ];
    for (const [candidate, recorded] of cases) {
      const { output } = state(candidate, recorded.sha);
      expect(output).toContain(decideApply(candidate, [recorded]).summary);
      expect(output).not.toContain(SECRET);
    }
  });

  const plan = (type: string, actions: string[]) => ({
    format_version: "1.2",
    resource_changes: [
      {
        address: `${type}.web`,
        mode: "managed",
        type,
        name: "web",
        change: {
          actions,
          before: { value: SECRET },
          after: { value: SECRET },
        },
      },
    ],
  });

  it("exits 1 and names a deployment replaced destroy-first", () => {
    const { exitCode, output } = cli(
      "plan",
      file("destroy-first.json", plan(DEPLOYMENT, ["delete", "create"])),
    );
    expect(exitCode).toBe(1);
    expect(output).toContain("deniz_site_deployment.web");
    expect(output).not.toContain(SECRET);
  });

  it.each([
    [DEPLOYMENT, ["create", "delete"]],
    [DEPLOYMENT, ["create"]],
    [DEPLOYMENT, ["delete"]],
    ["deniz_redis", ["delete", "create"]],
  ])("exits 0 for a %s with the actions %j", (type, actions) => {
    const path = file("fine.json", plan(type, actions));
    expect(cli("plan", path).exitCode).toBe(0);
  });

  // 3 means "skip" to the caller, so a failure must not look like one.
  const expectFailure = ({ exitCode, output }: ReturnType<typeof cli>) => {
    expect([0, 3]).not.toContain(exitCode);
    expect(output).not.toContain(SECRET);
  };

  it.each([
    ["bare text", SECRET],
    ["an unquoted value", `{"format_version":"1.0","password": ${SECRET}}`],
    ["a truncated file", `{"format_version":"1.0","password":"${SECRET}`],
    ["an empty file", ""],
    ["no format_version", { password: SECRET }],
  ])("fails on %s without quoting it", (_, content) => {
    const path = file("broken.json", content);
    expectFailure(cli("state", path, third));
    expectFailure(cli("plan", path));
  });

  it("fails on a file that does not exist", () => {
    const path = join(directory, "absent.json");
    expectFailure(cli("state", path, third));
    expectFailure(cli("plan", path));
  });

  it.each([
    ["no arguments", []],
    ["an unknown command", ["apply", "STATE", A]],
    ["state without a file", ["state"]],
    ["state without a sha", ["state", "STATE"]],
    ["a short sha", ["state", "STATE", A.slice(0, 7)]],
    ["a 39-character sha", ["state", "STATE", A.slice(1)]],
    ["a 41-character sha", ["state", "STATE", `${A}a`]],
    ["an uppercase sha", ["state", "STATE", A.toUpperCase()]],
    ["a sha that is not hex", ["state", "STATE", "g".repeat(40)]],
    ["a ref", ["state", "STATE", "HEAD"]],
    ["an empty sha", ["state", "STATE", ""]],
    ["state with an extra argument", ["state", "STATE", A, B]],
    ["state with an unknown flag", ["state", "STATE", A, "--force"]],
    ["plan without a file", ["plan"]],
    ["plan with an extra argument", ["plan", "PLAN", "PLAN"]],
    ["plan with an unknown flag", ["plan", "PLAN", "--force"]],
  ])("exits 2 on %s", (_, args) => {
    const files = new Map([
      ["STATE", file("usage-state.json", stateOf([]))],
      ["PLAN", file("usage-plan.json", plan(DEPLOYMENT, ["create"]))],
    ]);
    expect(cli(...args.map((arg) => files.get(arg) ?? arg)).exitCode).toBe(2);
  });
});
