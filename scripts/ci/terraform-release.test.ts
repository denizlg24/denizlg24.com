import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assembleRelease,
  type DevRecord,
  type PlanRecord,
  parseApprovedPlans,
  parseMatrix,
  planDigest,
  type ReleaseEntry,
  refusedPlan,
  releaseOutputs,
  releaseSummary,
} from "./terraform-release";

const COMMIT = "a1".repeat(20);
const OTHER = "b2".repeat(20);
const HASH = "c".repeat(64);
/** In every attribute, so that any printed value shows. */
const VALUE = "hunter2value";

interface Change {
  actions: string[];
  before: unknown;
  after: unknown;
  after_unknown: unknown;
  before_sensitive: unknown;
  after_sensitive: unknown;
}

interface Resource {
  address: string;
  mode: string;
  type: string;
  name: string;
  provider_name: string;
  change: Change;
}

const resource = (
  address: string,
  change: Partial<Change> = {},
  fields: Partial<Resource> = {},
): Resource => ({
  address,
  mode: "managed",
  type: address.split(".").at(-2) ?? "",
  name: address.split(".").at(-1) ?? "",
  provider_name: "registry.denizlg24.com/denizlg24/deniz",
  change: {
    actions: ["update"],
    before: {},
    after: {},
    after_unknown: {},
    before_sensitive: {},
    after_sensitive: {},
    ...change,
  },
  ...fields,
});

const plan = (...resources: Resource[]) => ({
  format_version: "1.2",
  terraform_version: "1.12.5",
  resource_changes: resources,
});

const siteWith = (after: Record<string, unknown>, change = {}) =>
  resource("deniz_site.web", {
    before: { health_path: "/old" },
    after: { health_path: "/new", cpu_limit: 2, ...after },
    ...change,
  });

const deployment = (commit: string) =>
  resource("deniz_site_deployment.web", {
    actions: ["create"],
    before: null,
    after: { commit_sha: commit, site: "web" },
    after_unknown: { id: true, hostname: true },
  });

const base = () => plan(siteWith({}), deployment(COMMIT));

/** The same JSON value with every object's keys in reverse order. */
function reversed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversed);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, entry]) => [key, reversed(entry)]),
  );
}

const messageOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("did not throw");
};

describe("planDigest", () => {
  it("is 64 hex characters and the same each time", () => {
    expect(planDigest(base())).toMatch(/^[0-9a-f]{64}$/);
    expect(planDigest(base())).toBe(planDigest(base()));
  });

  describe("is the same", () => {
    const same = (first: unknown, second: unknown) =>
      expect(planDigest(second)).toBe(planDigest(first));

    it("for reordered resources", () => {
      same(base(), plan(deployment(COMMIT), siteWith({})));
    });

    it("for reordered keys, nested ones included", () => {
      const nested = plan(
        siteWith({ tags: { a: "1", b: "2" }, repository: { owner: "o" } }),
      );
      same(nested, reversed(nested));
    });

    it("for another prior state", () => {
      same(
        plan(siteWith({})),
        plan(siteWith({}, { before: { health_path: "/other", extra: 1 } })),
      );
    });

    it.each([["no-op"], ["read"]])("for a changed %s entry", (action) => {
      const quiet = (value: string) =>
        resource("deniz_key_vault.kv", {
          actions: [action],
          before: { value },
          after: { value },
        });
      same(
        plan(...base().resource_changes, quiet("1")),
        plan(...base().resource_changes, quiet("2")),
      );
      same(base(), plan(...base().resource_changes, quiet("1")));
    });

    it.each(["etag", "provisioning_state", "status"])(
      "for another %s",
      (name) => {
        same(plan(siteWith({ [name]: "x" })), plan(siteWith({ [name]: "y" })));
      },
    );

    it("for another sensitive value", () => {
      const secret = (value: string) =>
        plan(siteWith({ token: value }, { after_sensitive: { token: true } }));
      same(secret("one"), secret("two"));
    });

    it("for another sensitive value deep inside", () => {
      const secret = (value: string) =>
        plan(
          siteWith(
            { values: { A: "plain", B: value }, list: ["x", value] },
            {
              after_sensitive: {
                values: { B: true },
                list: [false, true],
              },
            },
          ),
        );
      same(secret("one"), secret("two"));
    });

    it("for another value under a wholly sensitive attribute", () => {
      const secret = (value: string) =>
        plan(
          siteWith(
            { values: { A: value } },
            { after_sensitive: { values: true } },
          ),
        );
      same(secret("one"), secret("two"));
    });

    it("for another value of a wholly sensitive resource", () => {
      const secret = (value: string) =>
        plan(siteWith({ token: value }, { after_sensitive: true }));
      same(secret("one"), secret("two"));
    });
  });

  describe("differs", () => {
    const differ = (first: unknown, second: unknown) =>
      expect(planDigest(second)).not.toBe(planDigest(first));

    it("for another address", () => {
      differ(
        plan(resource("deniz_site.web")),
        plan(resource("deniz_site.api")),
      );
      differ(
        plan(resource("deniz_site.web")),
        plan(resource("module.a.deniz_site.web")),
      );
    });

    it.each([
      [["update"], ["create"]],
      [["update"], ["delete"]],
      [["update"], ["delete", "create"]],
      [
        ["delete", "create"],
        ["create", "delete"],
      ],
      [["delete"], ["forget"]],
      [["update"], ["no-op"]],
    ])("for %j instead of %j", (first, second) => {
      differ(
        plan(resource("deniz_site.web", { actions: first })),
        plan(resource("deniz_site.web", { actions: second })),
      );
    });

    it("for another commit", () => {
      differ(plan(deployment(COMMIT)), plan(deployment(OTHER)));
    });

    it("for one more resource", () => {
      differ(
        base(),
        plan(...base().resource_changes, resource("deniz_site.api")),
      );
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
      ["string", { root_directory: "a" }, { root_directory: "b" }],
      ["number", { cpu_limit: 1 }, { cpu_limit: 2 }],
      ["number for its text", { cpu_limit: 1 }, { cpu_limit: "1" }],
      ["value for null", { root_directory: "a" }, { root_directory: null }],
      ["false for null", { force: false }, { force: null }],
      ["nested value", { tags: { a: "1" } }, { tags: { a: "2" } }],
      ["nested key", { tags: { a: "1" } }, { tags: { b: "1" } }],
      ["list order", { hosts: ["a", "b"] }, { hosts: ["b", "a"] }],
      ["list item", { hosts: ["a"] }, { hosts: ["a", "b"] }],
      ["list split", { hosts: ["a", "b"] }, { hosts: ["a,b"] }],
    ])("for another %s", (_, first, second) => {
      differ(plan(siteWith(first)), plan(siteWith(second)));
    });

    it("for a plain value beside a sensitive one", () => {
      const mixed = (plainValue: string) =>
        plan(
          siteWith(
            { values: { A: plainValue, B: "secret" } },
            { after_sensitive: { values: { B: true } } },
          ),
        );
      differ(mixed("1"), mixed("2"));
    });

    it("for a plain list item beside a sensitive one", () => {
      const mixed = (plainValue: string) =>
        plan(
          siteWith(
            { hosts: [plainValue, "secret"] },
            { after_sensitive: { hosts: [false, true] } },
          ),
        );
      differ(mixed("1"), mixed("2"));
    });

    it("for a value that becomes unknown", () => {
      const { url: _, ...known } = { url: "x", site: "web" };
      differ(
        plan(resource("deniz_site.web", { after: { url: "x", site: "web" } })),
        plan(
          resource("deniz_site.web", {
            after: known,
            after_unknown: { url: true },
          }),
        ),
      );
    });

    it("for an absent value that becomes unknown, nested too", () => {
      for (const unknown of [{ url: true }, { tags: { a: true } }])
        differ(
          plan(siteWith({ tags: {} })),
          plan(siteWith({ tags: {} }, { after_unknown: unknown })),
        );
    });

    it.each(["etag", "provisioning_state", "status"])(
      "for another value under the key %s of a map the owner wrote",
      (name) => {
        const tagged = (value: string) =>
          plan(siteWith({ tags: { [name]: value } }));
        differ(tagged("1"), tagged("2"));
      },
    );
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["undefined", undefined],
    ["a list", []],
    ["a string", "plan"],
    ["an empty object", {}],
    ["no format_version", { resource_changes: [] }],
    [
      "resource_changes that is not a list",
      { format_version: "1.2", resource_changes: {} },
    ],
    [
      "an entry without an address",
      {
        format_version: "1.2",
        resource_changes: [
          { type: "deniz_site", change: { actions: ["update"] } },
        ],
      },
    ],
    [
      "an entry without a change",
      {
        format_version: "1.2",
        resource_changes: [{ address: "deniz_site.web", type: "deniz_site" }],
      },
    ],
  ])("throws on %s", (_, value) => {
    expect(() => planDigest(value)).toThrow();
  });

  it("throws without quoting a value", () => {
    const broken = {
      format_version: "1.2",
      resource_changes: [
        { type: "deniz_secret", change: { after: { value: VALUE } } },
      ],
    };
    expect(messageOf(() => planDigest(broken))).not.toContain(VALUE);
  });
});

const entry = (workspace: string, dev = false): ReleaseEntry => ({
  workspace,
  dev,
  entry: {
    workspace,
    directory: `apps/${workspace}/infra`,
    migrates: "",
    ...(dev ? { dev: true } : {}),
  },
});

const planned = (
  workspace: string,
  overrides: Partial<PlanRecord> = {},
): PlanRecord => ({
  workspace,
  commitSha: COMMIT,
  digest: HASH,
  changes: 1,
  lines: ["deniz_site_deployment.web: create"],
  ...overrides,
});

const deployedDev = (
  workspace: string,
  overrides: Partial<DevRecord> = {},
): DevRecord => ({
  workspace,
  commitSha: COMMIT,
  deployments: ["deniz_site_deployment.dev"],
  ...overrides,
});

describe("assembleRelease", () => {
  const assemble = (
    selected: ReleaseEntry[],
    plans: PlanRecord[],
    deployed: DevRecord[] = [],
    skipDev = false,
  ) =>
    assembleRelease(selected, plans, deployed, { commitSha: COMMIT, skipDev });
  const names = (release: ReturnType<typeof assemble>) => ({
    released: release.released.map((item) => item.entry.workspace),
    held: release.held.map((item) => item.workspace),
  });

  it("releases a workspace whose plan changes something", () => {
    const release = assemble([entry("shop")], [planned("shop")]);
    expect(release).toEqual({
      released: [{ entry: entry("shop"), plan: planned("shop") }],
      held: [],
    });
  });

  it("releases one with dev once dev runs this commit", () => {
    expect(
      names(
        assemble(
          [entry("shop", true)],
          [planned("shop")],
          [deployedDev("shop")],
        ),
      ),
    ).toEqual({ released: ["shop"], held: [] });
  });

  it.each<[string, PlanRecord[], DevRecord[]]>([
    ["there is no plan", [], [deployedDev("shop")]],
    [
      "the plan is of another commit",
      [planned("shop", { commitSha: OTHER })],
      [deployedDev("shop")],
    ],
    [
      "the plan is another workspace's",
      [planned("shop-2")],
      [deployedDev("shop")],
    ],
    ["dev was not deployed", [planned("shop")], []],
    [
      "dev runs another commit",
      [planned("shop")],
      [deployedDev("shop", { commitSha: OTHER })],
    ],
    ["dev is another workspace's", [planned("shop")], [deployedDev("shop-2")]],
  ])("holds a workspace with dev back when %s", (_, plans, deployed) => {
    const release = assemble([entry("shop", true)], plans, deployed);
    expect(names(release)).toEqual({ released: [], held: ["shop"] });
    expect(release.held[0]?.reason.trim()).not.toBe("");
  });

  it("does not release a plan that changes nothing", () => {
    expect(
      names(
        assemble([entry("shop")], [planned("shop", { changes: 0, lines: [] })]),
      ).released,
    ).toEqual([]);
  });

  it("releases without dev when dev is skipped, but not without a plan", () => {
    const selected = [entry("shop", true), entry("blog", true)];
    expect(names(assemble(selected, [planned("shop")], [], true))).toEqual({
      released: ["shop"],
      held: ["blog"],
    });
  });

  it("holds one back without affecting the others", () => {
    const selected = [
      entry("a"),
      entry("b", true),
      entry("c", true),
      entry("d"),
    ];
    expect(
      names(
        assemble(
          selected,
          [planned("d"), planned("c"), planned("b"), planned("a")],
          [deployedDev("c")],
        ),
      ),
    ).toEqual({ released: ["a", "c", "d"], held: ["b"] });
  });

  it("never releases a workspace that was not selected", () => {
    expect(
      names(assemble([entry("a")], [planned("a"), planned("extra")])).released,
    ).toEqual(["a"]);
  });

  it("releases nothing when nothing is selected", () => {
    expect(assemble([], [planned("a")])).toEqual({ released: [], held: [] });
  });
});

describe("the release's outputs", () => {
  const read = (lines: string[]) =>
    Object.fromEntries(
      lines.map((line) => {
        expect(line).not.toContain("\n");
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      }),
    );
  const release = assembleRelease(
    [entry("shop", true), entry("blog")],
    [planned("shop")],
    [deployedDev("shop")],
    { commitSha: COMMIT, skipDev: false },
  );

  it("pass on the released matrix entries and the plans to approve", () => {
    const printed = read(releaseOutputs(release));
    expect(Object.keys(printed).sort()).toEqual(["any", "matrix", "plans"]);
    expect(printed.any).toBe("true");
    expect(JSON.parse(printed.matrix ?? "")).toEqual({
      include: [entry("shop", true).entry],
    });
    expect(parseApprovedPlans(JSON.parse(printed.plans ?? ""))).toEqual([
      { workspace: "shop", commitSha: COMMIT, digest: HASH },
    ]);
  });

  it("say when nothing is released", () => {
    const printed = read(releaseOutputs({ released: [], held: [] }));
    expect(printed.any).toBe("false");
    expect(JSON.parse(printed.matrix ?? "")).toEqual({ include: [] });
  });

  it("the summary names the commit, what is released and why the rest is not", () => {
    const text = releaseSummary(release, COMMIT).join("\n");
    expect(text).toContain(COMMIT.slice(0, 7));
    expect(text).toContain("shop");
    expect(text).toContain("deniz_site_deployment.web");
    expect(text).toContain("blog");
    expect(text).toContain(release.held[0]?.reason ?? "no reason");
  });
});

describe("parseMatrix", () => {
  it("keeps every entry as it came and reads its dev", () => {
    const include = [entry("shop", true).entry, entry("blog").entry];
    expect(parseMatrix({ include })).toEqual([
      entry("shop", true),
      entry("blog"),
    ]);
  });

  it("reads an empty matrix", () => {
    expect(parseMatrix({ include: [] })).toEqual([]);
  });

  it.each<[unknown]>([
    [null],
    [[]],
    [{}],
    [{ include: {} }],
    [{ include: [null] }],
    [{ include: [{ directory: "apps/shop/infra" }] }],
    [{ include: [{ workspace: 3 }] }],
  ])("throws on %j", (value) => {
    expect(() => parseMatrix(value)).toThrow();
  });
});

describe("parseApprovedPlans", () => {
  const good = { workspace: "shop", commitSha: COMMIT, digest: HASH };

  it("reads what the outputs print", () => {
    expect(parseApprovedPlans([good])).toEqual([good]);
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["an object", {}],
    ["a string", "[]"],
    ["a null entry", [null]],
    ["no workspace", [{ commitSha: COMMIT, digest: HASH }]],
    ["no commit", [{ workspace: "shop", digest: HASH }]],
    ["no digest", [{ workspace: "shop", commitSha: COMMIT }]],
    ["a digest that is not a string", [{ ...good, digest: 1 }]],
  ])("throws on %s", (_, value) => {
    expect(() => parseApprovedPlans(value)).toThrow();
  });
});

describe("refusedPlan", () => {
  const target = { workspace: "shop", commitSha: COMMIT };
  const approved = { ...target, digest: planDigest(base()) };

  it("is null when workspace, commit and digest all match", () => {
    expect(refusedPlan(base(), target, [approved])).toBeNull();
    expect(
      refusedPlan(base(), target, [
        { ...approved, workspace: "blog", digest: HASH },
        approved,
      ]),
    ).toBeNull();
  });

  it.each([
    ["nothing was approved", []],
    ["another workspace was", [{ ...approved, workspace: "blog" }]],
    ["another commit was", [{ ...approved, commitSha: OTHER }]],
    ["another digest was", [{ ...approved, digest: HASH }]],
    [
      "each part matches in a different approval",
      [
        { ...approved, workspace: "blog" },
        { ...approved, commitSha: OTHER },
        { ...approved, digest: HASH },
      ],
    ],
  ])("says why when %s", (_, plans) => {
    expect(refusedPlan(base(), target, plans)?.trim()).toMatch(/\S/);
  });

  it("refuses a plan that changed since, without quoting it", () => {
    const reason = refusedPlan(plan(siteWith({ secret: VALUE })), target, [
      approved,
    ]);
    expect(reason).toMatch(/\S/);
    expect(reason).not.toContain(VALUE);
  });
});

describe("the command", () => {
  let directory = "";
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "terraform-release-"));
  });
  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const write = (name: string, value: unknown) => {
    const path = join(directory, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };

  const cli = (...args: string[]) => {
    const result = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "terraform-release.ts"),
        ...args,
      ],
      {
        cwd: directory,
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      },
    );
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      output: result.stdout.toString() + result.stderr.toString(),
    };
  };

  /** Every attribute, tag and secret holds the value. */
  const loaded = (commit: string) =>
    plan(
      siteWith(
        { root_directory: VALUE, tags: { a: VALUE }, token: VALUE },
        {
          before: { root_directory: `${VALUE}-old` },
          after_sensitive: { token: true },
        },
      ),
      deployment(commit),
    );
  const state = {
    format_version: "1.0",
    values: {
      root_module: {
        resources: [
          {
            address: "deniz_site_deployment.dev",
            mode: "managed",
            type: "deniz_site_deployment",
            name: "dev",
            values: { id: "dep-1", status: "ready", hostname: VALUE },
            sensitive_values: {},
          },
        ],
      },
    },
  };

  it("takes a run from its plans to an approved apply, showing no value", () => {
    const records = join(directory, "release");
    mkdirSync(records, { recursive: true });
    const at = ["--commit", COMMIT] as const;
    const planFile = write("plan.json", loaded(COMMIT));
    const shown: string[] = [];
    const ok = (...args: string[]) => {
      const result = cli(...args);
      expect(`${result.exitCode} ${result.output}`).toStartWith("0 ");
      shown.push(result.output);
      return result.stdout;
    };

    for (const workspace of ["shop", "blog"]) {
      const out = join(records, `plan-${workspace}.json`);
      ok("record", planFile, "--workspace", workspace, ...at, "--out", out);
      shown.push(readFileSync(out, "utf8"));
    }
    const devOut = join(records, "dev-shop.json");
    ok(
      "deployed",
      write("state.json", state),
      "--workspace",
      "shop",
      ...at,
      "--out",
      devOut,
    );
    shown.push(readFileSync(devOut, "utf8"));

    const summary = join(directory, "summary.md");
    appendFileSync(summary, "before\n");
    const printed = ok(
      "collect",
      records,
      "--matrix",
      JSON.stringify({
        include: [entry("shop", true).entry, entry("blog", true).entry],
      }),
      ...at,
      "--summary",
      summary,
    );
    const text = readFileSync(summary, "utf8");
    expect(text).toStartWith("before\n");
    shown.push(text);
    expect(shown.join("\n")).not.toContain(VALUE);

    const plans =
      printed
        .split("\n")
        .find((line) => line.startsWith("plans="))
        ?.slice("plans=".length) ?? "";
    // blog never reached dev.
    expect(
      parseApprovedPlans(JSON.parse(plans)).map(({ workspace }) => workspace),
    ).toEqual(["shop"]);

    const check = (file: string, workspace: string, commit: string) =>
      cli(
        "check",
        file,
        "--workspace",
        workspace,
        "--commit",
        commit,
        "--plans",
        plans,
      );
    expect(check(planFile, "shop", COMMIT).exitCode).toBe(0);
    for (const refused of [
      check(planFile, "blog", COMMIT),
      check(planFile, "shop", OTHER),
      check(write("other.json", loaded(OTHER)), "shop", COMMIT),
    ]) {
      expect(refused.exitCode).not.toBe(0);
      expect(refused.output).not.toContain(VALUE);
    }
  });

  it.each([
    ["no arguments", []],
    ["an unknown command", ["apply"]],
    ["record without a plan", ["record", "--workspace", "shop"]],
    ["check without approved plans", ["check", "plan.json"]],
  ])("fails on %s", (_, args) => {
    expect(cli(...args).exitCode).not.toBe(0);
  });

  it("fails on a broken plan without quoting it", () => {
    const path = join(directory, "broken.json");
    writeFileSync(path, `{"format_version":"1.2","password":"${VALUE}`);
    const { exitCode, output } = cli(
      "record",
      path,
      "--workspace",
      "shop",
      "--commit",
      COMMIT,
      "--out",
      join(directory, "never.json"),
    );
    expect(exitCode).not.toBe(0);
    expect(output).not.toContain(VALUE);
  });
});
