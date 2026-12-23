import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluatePlan,
  planLines,
  type ResourceChange,
  stateDeployments,
} from "./terraform-plan-guard";

const SECRET = "hunter2secret";
const DEPLOYMENT = "deniz_site_deployment";

/** An entry of `resource_changes`; every value field holds the secret. */
const change = (address: string, type: string, actions: string[]) => ({
  address,
  mode: "managed",
  type,
  name: address.split(".").at(-1),
  provider_name: "registry.opentofu.org/denizlg24/deniz",
  change: {
    actions,
    before: actions.includes("create") ? null : { value: SECRET },
    after: actions.includes("delete") ? null : { value: SECRET },
    after_unknown: {},
    before_sensitive: false,
    after_sensitive: { value: true },
  },
});

const plan = (...changes: ReturnType<typeof change>[]) => ({
  format_version: "1.2",
  terraform_version: "1.12.5",
  variables: { password: { value: SECRET } },
  planned_values: { root_module: {} },
  resource_changes: changes,
});

const site = (...actions: string[]) =>
  change("deniz_site.web", "deniz_site", actions);

const siteChange = (...actions: string[]): ResourceChange => ({
  address: "deniz_site.web",
  type: "deniz_site",
  actions,
});

const messageOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("did not throw");
};

describe("evaluatePlan", () => {
  it("counts a create as an addition", () => {
    expect(evaluatePlan(plan(site("create")))).toEqual({
      add: 1,
      change: 0,
      destroy: 0,
      changes: [siteChange("create")],
      destructive: [],
    });
  });

  it("counts an update as a change", () => {
    expect(evaluatePlan(plan(site("update")))).toEqual({
      add: 0,
      change: 1,
      destroy: 0,
      changes: [siteChange("update")],
      destructive: [],
    });
  });

  it("counts a delete as a destruction and calls it destructive", () => {
    expect(evaluatePlan(plan(site("delete")))).toEqual({
      add: 0,
      change: 0,
      destroy: 1,
      changes: [siteChange("delete")],
      destructive: [siteChange("delete")],
    });
  });

  it.each([[["delete", "create"]], [["create", "delete"]]])(
    "counts the replace %j as an addition and a destruction",
    (actions) => {
      expect(evaluatePlan(plan(site(...actions)))).toEqual({
        add: 1,
        change: 0,
        destroy: 1,
        changes: [siteChange(...actions)],
        destructive: [siteChange(...actions)],
      });
    },
  );

  it.each(["no-op", "read"])("leaves out %s", (action) => {
    expect(evaluatePlan(plan(site(action)))).toEqual({
      add: 0,
      change: 0,
      destroy: 0,
      changes: [],
      destructive: [],
    });
  });

  it("lists a forget without counting it", () => {
    expect(evaluatePlan(plan(site("forget")))).toEqual({
      add: 0,
      change: 0,
      destroy: 0,
      changes: [siteChange("forget")],
      destructive: [],
    });
  });

  it.each([
    [["delete"], 0],
    [["delete", "create"], 1],
    [["create", "delete"], 1],
  ])(
    "counts %j of a deployment without calling it destructive",
    (actions, add) => {
      const report = evaluatePlan(
        plan(change("deniz_site_deployment.web", DEPLOYMENT, actions)),
      );
      expect(report.add).toBe(add);
      expect(report.destroy).toBe(1);
      expect(report.changes).toHaveLength(1);
      expect(report.destructive).toEqual([]);
    },
  );

  it("exempts by type, not by what the address or type looks like", () => {
    const report = evaluatePlan(
      plan(
        change("deniz_site.deniz_site_deployment", "deniz_site", ["delete"]),
        change("deniz_site_deployment_hook.a", "deniz_site_deployment_hook", [
          "delete",
        ]),
      ),
    );
    expect(report.destructive).toHaveLength(2);
  });

  it("sees a delete inside a child module", () => {
    const address = 'module.data["eu"].module.pg.deniz_postgres.main';
    const entry = {
      ...change(address, "deniz_postgres", ["delete"]),
      module_address: 'module.data["eu"].module.pg',
    };
    expect(evaluatePlan(plan(entry)).destructive).toEqual([
      { address, type: "deniz_postgres", actions: ["delete"] },
    ]);
  });

  it("sees the delete of a deposed object beside its live one", () => {
    const report = evaluatePlan(
      plan(site("update"), { ...site("delete"), ...{ deposed: "a1b2c3d4" } }),
    );
    expect(report).toMatchObject({ add: 0, change: 1, destroy: 1 });
    expect(report.changes).toHaveLength(2);
    expect(report.destructive).toEqual([siteChange("delete")]);
  });

  it("treats a plan without resource_changes as empty", () => {
    const empty = {
      add: 0,
      change: 0,
      destroy: 0,
      changes: [],
      destructive: [],
    };
    expect(evaluatePlan({ format_version: "1.2" })).toEqual(empty);
    expect(evaluatePlan(plan())).toEqual(empty);
    // Drift is what happened outside the plan, not what the plan will do.
    expect(
      evaluatePlan({ format_version: "1.2", resource_drift: [site("delete")] }),
    ).toEqual(empty);
  });

  it("adds up a whole apply", () => {
    const report = evaluatePlan(
      plan(
        site("update"),
        change("deniz_postgres.main", "deniz_postgres", ["no-op"]),
        change("deniz_secret.key", "deniz_secret", ["create"]),
        change("deniz_secret.old", "deniz_secret", ["delete"]),
        change("deniz_redis.cache", "deniz_redis", ["delete", "create"]),
        change("deniz_group.shop", "deniz_group", ["forget"]),
        change("data.deniz_site.other", "deniz_site", ["read"]),
        change("deniz_site_deployment.web", DEPLOYMENT, ["delete", "create"]),
      ),
    );
    expect(report).toMatchObject({ add: 3, change: 1, destroy: 3 });
    expect(report.changes.map(({ address }) => address).sort()).toEqual([
      "deniz_group.shop",
      "deniz_redis.cache",
      "deniz_secret.key",
      "deniz_secret.old",
      "deniz_site.web",
      "deniz_site_deployment.web",
    ]);
    expect(report.destructive.map(({ address }) => address).sort()).toEqual([
      "deniz_redis.cache",
      "deniz_secret.old",
    ]);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a list", []],
    ["a string", "plan"],
    ["a number", 3],
  ])("refuses %s", (_, value) => {
    expect(() => evaluatePlan(value)).toThrow();
  });

  it("refuses a plan without a format_version", () => {
    expect(() => evaluatePlan({ resource_changes: [] })).toThrow();
    expect(() => evaluatePlan({})).toThrow();
  });

  it.each([
    ["is null", null],
    ["is a string", "deniz_site.web"],
    ["has no address", { type: "deniz_site", change: { actions: ["create"] } }],
    [
      "has no type",
      { address: "deniz_site.web", change: { actions: ["create"] } },
    ],
    ["has no change", { address: "deniz_site.web", type: "deniz_site" }],
    [
      "has a null change",
      { address: "deniz_site.web", type: "deniz_site", change: null },
    ],
    [
      "has no actions",
      { address: "deniz_site.web", type: "deniz_site", change: {} },
    ],
    [
      "has actions that are not a list",
      {
        address: "deniz_site.web",
        type: "deniz_site",
        change: { actions: "delete" },
      },
    ],
    [
      "has an action that is not a string",
      {
        address: "deniz_site.web",
        type: "deniz_site",
        change: { actions: [1] },
      },
    ],
  ])("refuses an entry that %s", (_, entry) => {
    expect(() =>
      evaluatePlan({ format_version: "1.2", resource_changes: [entry] }),
    ).toThrow();
  });

  it("refuses resource_changes that is not a list", () => {
    expect(() =>
      evaluatePlan({ format_version: "1.2", resource_changes: {} }),
    ).toThrow();
  });

  it.each([[[]], [["explode"]], [["DELETE"]], [["create", "explode"]]])(
    "refuses the actions %j",
    (actions) => {
      expect(() => evaluatePlan(plan(site(...actions)))).toThrow();
    },
  );

  it("refuses a bad entry that follows good ones", () => {
    expect(() => evaluatePlan(plan(site("create"), site("explode")))).toThrow();
  });

  it("does not quote values when it refuses an entry", () => {
    expect(messageOf(() => evaluatePlan(plan(site("explode"))))).not.toContain(
      SECRET,
    );
    expect(
      messageOf(() =>
        evaluatePlan({
          format_version: "1.2",
          resource_changes: [
            { type: "deniz_secret", change: { before: { value: SECRET } } },
          ],
        }),
      ),
    ).not.toContain(SECRET);
  });
});

describe("planLines", () => {
  const report = evaluatePlan(
    plan(
      site("update"),
      change("deniz_secret.key", "deniz_secret", ["create"]),
      change("deniz_redis.cache", "deniz_redis", ["delete"]),
      change("deniz_group.shop", "deniz_group", ["forget"]),
      change("deniz_postgres.same", "deniz_postgres", ["no-op"]),
    ),
  );

  it("names every change by address and no unchanged resource", () => {
    const text = planLines(report).join("\n");
    for (const { address } of report.changes) expect(text).toContain(address);
    expect(text).not.toContain("deniz_postgres.same");
  });

  it("never contains a value", () => {
    expect(planLines(report).join("\n")).not.toContain(SECRET);
    expect(JSON.stringify(report)).not.toContain(SECRET);
  });
});

const resource = (
  address: string,
  type: string,
  id: string,
  status: string,
) => ({
  address,
  mode: "managed",
  type,
  name: "web",
  values: { id, status, hostname: SECRET },
  sensitive_values: {},
});

const state = {
  format_version: "1.0",
  terraform_version: "1.12.5",
  values: {
    root_module: {
      resources: [
        resource("deniz_site.web", "deniz_site", "site-id", "running"),
        resource("deniz_site_deployment.web", DEPLOYMENT, "dep-1", "ready"),
      ],
      child_modules: [
        {
          address: "module.api",
          resources: [
            resource(
              "module.api.deniz_site_deployment.web",
              DEPLOYMENT,
              "dep-2",
              "superseded",
            ),
          ],
          child_modules: [
            {
              address: "module.api.module.worker",
              resources: [
                resource(
                  "module.api.module.worker.deniz_site_deployment.web",
                  DEPLOYMENT,
                  "dep-3",
                  "failed",
                ),
              ],
            },
          ],
        },
        { address: "module.empty" },
      ],
    },
  },
};

describe("stateDeployments", () => {
  it("returns the deployments of the root and of every child module", () => {
    expect(
      stateDeployments(state).sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual([
      { address: "deniz_site_deployment.web", id: "dep-1", status: "ready" },
      {
        address: "module.api.deniz_site_deployment.web",
        id: "dep-2",
        status: "superseded",
      },
      {
        address: "module.api.module.worker.deniz_site_deployment.web",
        id: "dep-3",
        status: "failed",
      },
    ]);
  });

  it("returns none for an empty state", () => {
    // What `tofu show -json` prints before the first apply.
    expect(stateDeployments({ format_version: "1.0" })).toEqual([]);
    expect(
      stateDeployments({ format_version: "1.0", values: { root_module: {} } }),
    ).toEqual([]);
  });

  it("returns none for a state without deployments", () => {
    expect(
      stateDeployments({
        format_version: "1.0",
        values: {
          root_module: {
            resources: [resource("deniz_site.web", "deniz_site", "s", "up")],
          },
        },
      }),
    ).toEqual([]);
  });
});

describe("terraform-plan-guard CLI", () => {
  let directory: string;

  const file = (name: string, content: unknown) => {
    const path = join(directory, name);
    writeFileSync(
      path,
      typeof content === "string" ? content : JSON.stringify(content),
    );
    return path;
  };

  const cli = (...args: string[]) => {
    const result = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "terraform-plan-guard.ts"),
        ...args,
      ],
      {
        cwd: directory,
        env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      },
    );
    return {
      exitCode: result.exitCode,
      output: result.stdout.toString() + result.stderr.toString(),
    };
  };

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "terraform-plan-guard-"));
  });

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("passes a plan that destroys nothing but deployments", () => {
    const path = file(
      "safe.json",
      plan(
        site("update"),
        change("deniz_site_deployment.web", DEPLOYMENT, ["delete", "create"]),
      ),
    );
    const { exitCode, output } = cli("plan", path);
    expect(exitCode).toBe(0);
    expect(output).toContain("deniz_site.web");
    expect(output).toContain("deniz_site_deployment.web");
    expect(output).not.toContain(SECRET);
  });

  it("exits 1 on a destructive plan and names the resource", () => {
    const { exitCode, output } = cli(
      "plan",
      file("destructive.json", plan(site("delete", "create"))),
    );
    expect(exitCode).toBe(1);
    expect(output).toContain("deniz_site.web");
    expect(output).not.toContain(SECRET);
  });

  it.each(["--allow-destroy", "--report-only"])(
    "lets a destructive plan through with %s and says so",
    (flag) => {
      const path = file("allowed.json", plan(site("delete")));
      const blocked = cli("plan", path);
      const allowed = cli("plan", path, flag);
      expect(allowed.exitCode).toBe(0);
      expect(allowed.output).toContain("deniz_site.web");
      expect(allowed.output).not.toBe(blocked.output);
      expect(allowed.output).not.toContain(SECRET);
    },
  );

  it.each([
    ["bare text", SECRET],
    ["an unquoted value", `{"format_version":"1.2","password": ${SECRET}}`],
    ["a truncated file", `{"format_version":"1.2","password":"${SECRET}`],
  ])("fails on %s without quoting it", (_, content) => {
    const path = file("broken.json", content);
    for (const command of ["plan", "deployments"]) {
      const { exitCode, output } = cli(command, path);
      expect(exitCode).not.toBe(0);
      expect(output).not.toContain(SECRET);
    }
  });

  it("prints every recorded deployment", () => {
    const { exitCode, output } = cli("deployments", file("state.json", state));
    expect(exitCode).toBe(0);
    for (const { address, id, status } of [
      { address: "deniz_site_deployment.web", id: "dep-1", status: "ready" },
      {
        address: "module.api.deniz_site_deployment.web",
        id: "dep-2",
        status: "superseded",
      },
      {
        address: "module.api.module.worker.deniz_site_deployment.web",
        id: "dep-3",
        status: "failed",
      },
    ]) {
      const line = output
        .split("\n")
        .find((candidate) => candidate.includes(id));
      expect(line).toContain(address);
      expect(line).toContain(status);
    }
    expect(output).not.toContain(SECRET);
  });

  it("says when no deployment is recorded", () => {
    const { exitCode, output } = cli(
      "deployments",
      file("empty.json", { format_version: "1.0" }),
    );
    expect(exitCode).toBe(0);
    expect(output).toContain("none recorded");
  });

  it.each([
    ["no arguments", []],
    ["an unknown command", ["apply", "plan.json"]],
    ["plan without a file", ["plan"]],
    ["deployments without a file", ["deployments"]],
    ["an unknown flag", ["plan", "plan.json", "--force"]],
    ["a second file", ["plan", "plan.json", "other.json"]],
  ])("exits 2 on %s", (_, args) => {
    file("plan.json", plan());
    expect(cli(...args).exitCode).toBe(2);
  });
});
