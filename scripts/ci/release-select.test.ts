import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { releasePaths, selectRelease } from "./release-select";

type Packages = Parameters<typeof selectRelease>[1];

/**
 * daemon -> core -> schemas and metadata -> native; blog -> ui. `cycle` and
 * `loop` depend on each other, and daemon reaches them through core.
 */
const packages: Packages = [
  { name: "daemon", directory: "apps/daemon", dependencies: ["@repo/core"] },
  {
    name: "daemon-mobile",
    directory: "apps/daemon-mobile",
    dependencies: ["@repo/ui"],
  },
  {
    name: "metadata",
    directory: "apps/metadata",
    dependencies: ["@repo/native"],
  },
  { name: "blog", directory: "apps/blog", dependencies: ["@repo/ui"] },
  {
    name: "@repo/core",
    directory: "packages/core",
    dependencies: ["@repo/schemas", "@repo/cycle"],
  },
  { name: "@repo/schemas", directory: "packages/schemas", dependencies: [] },
  { name: "@repo/native", directory: "packages/native", dependencies: [] },
  { name: "@repo/ui", directory: "packages/ui", dependencies: [] },
  {
    name: "@repo/cycle",
    directory: "packages/cycle",
    dependencies: ["@repo/loop"],
  },
  {
    name: "@repo/loop",
    directory: "packages/loop",
    dependencies: ["@repo/cycle"],
  },
];

const daemonPaths = [
  "apps/daemon/**",
  "packages/core/**",
  "packages/schemas/**",
  "infra/dr/**",
  "infra/compose/*.yml",
  "infra/scripts/install.sh",
  ".github/workflows/release-daemon.yml",
  "bun.lock",
  "package.json",
];

const releases = (
  changed: string[],
  {
    paths = daemonPaths,
    affected = [],
    scoped,
  }: {
    paths?: string[];
    affected?: string[] | null;
    scoped?: Record<string, string[]>;
  } = {},
) =>
  selectRelease(
    paths,
    packages,
    changed,
    affected === null ? null : new Set(affected),
    scoped && new Map(Object.entries(scoped)),
  ).release;

describe("releasePaths", () => {
  it("returns the push paths in order, without the comments between them", () => {
    expect(
      releasePaths(`
name: Release daemon
on:
  push:
    branches: [main]
    paths:
      - "apps/daemon/**"
      # ships with the daemon
      - infra/systemd/daemon.service
      - "bun.lock"
  pull_request:
    paths:
      - "apps/other/**"
  workflow_dispatch:
jobs: {}
`),
    ).toEqual(["apps/daemon/**", "infra/systemd/daemon.service", "bun.lock"]);
  });

  it.each([
    ["no triggers", "name: Release\njobs: {}\n"],
    ["no push trigger", "on:\n  workflow_dispatch:\n"],
    ["push as the only trigger", "on: push\n"],
    ["a list of triggers", "on: [push, workflow_dispatch]\n"],
    ["a bare push trigger", "on:\n  push:\n"],
    ["a push without paths", "on:\n  push:\n    branches: [main]\n"],
    ["an empty path list", "on:\n  push:\n    paths: []\n"],
    [
      "paths on another trigger only",
      'on:\n  push:\n    branches: [main]\n  pull_request:\n    paths: ["apps/**"]\n',
    ],
    ["an empty file", ""],
  ])("throws for %s", (_, text) => {
    expect(() => releasePaths(text)).toThrow();
  });
});

describe("selectRelease for changed files", () => {
  it.each([
    ["directly in the app", "apps/daemon/main.ts"],
    ["deep in the app", "apps/daemon/src/a/b/c.ts"],
    ["hidden in the app", "apps/daemon/.dockerignore"],
    ["in a listed package", "packages/core/src/index.ts"],
    ["matching a single-level glob", "infra/compose/pi.yml"],
    ["listed literally", "infra/scripts/install.sh"],
    ["that is the workflow itself", ".github/workflows/release-daemon.yml"],
  ])("releases for a file %s", (_, path) => {
    expect(releases([path])).toBe(true);
  });

  it.each([
    "apps/blog/page.tsx",
    "apps/daemon-mobile/app.tsx",
    "packages/core-extra/index.ts",
    "infra/compose/nested/pi.yml",
    "infra/compose/pi.yaml",
    "infra/scripts/install.sh.bak",
    "infra/scripts/other.sh",
    ".github/workflows/ci.yml",
    "docs/apps/daemon/main.ts",
  ])("does not release for %s", (path) => {
    expect(releases([path])).toBe(false);
  });

  it("does not release for an unlisted package, even one the app uses", () => {
    expect(releases(["packages/cycle/index.ts"])).toBe(false);
  });

  it("does not release when nothing changed", () => {
    expect(releases([])).toBe(false);
    expect(releases([], { affected: null })).toBe(false);
  });

  it("releases for one matching file among others, in any order", () => {
    const changed = ["apps/blog/page.tsx", "README.md", "apps/daemon/main.ts"];
    expect(releases(changed)).toBe(true);
    expect(releases(changed.toReversed())).toBe(true);
  });

  it("releases for the root package.json when it is listed", () => {
    expect(releases(["package.json"])).toBe(true);
  });

  it("does not release for the root package.json when it is not listed", () => {
    expect(releases(["package.json"], { paths: ["apps/daemon/**"] })).toBe(
      false,
    );
  });

  it("does not take another app's package.json for the root one", () => {
    expect(releases(["apps/blog/package.json"])).toBe(false);
  });
});

describe("selectRelease for markdown", () => {
  it.each([
    "apps/daemon/AGENTS.md",
    "apps/daemon/docs/a/b.md",
    "packages/core/README.md",
  ])("does not release for %s", (path) => {
    expect(releases([path])).toBe(false);
  });

  it("releases for markdown elsewhere that a path matches", () => {
    expect(releases(["infra/dr/RUNBOOK.md"])).toBe(true);
    expect(releases(["infra/dr/restore/steps.md"])).toBe(true);
  });

  it("does not release for markdown elsewhere that no path matches", () => {
    expect(releases(["README.md", "docs/plan.md"])).toBe(false);
  });

  it("still releases for code changed beside markdown", () => {
    expect(releases(["apps/daemon/AGENTS.md", "apps/daemon/main.ts"])).toBe(
      true,
    );
  });

  it("does not mistake a name merely containing .md for markdown", () => {
    expect(releases(["apps/daemon/page.mdx.ts"])).toBe(true);
    expect(releases(["apps/daemon/readme.md.ts"])).toBe(true);
  });
});

describe("selectRelease for bun.lock", () => {
  it.each([
    ["the released app", "daemon"],
    ["a direct dependency", "@repo/core"],
    ["a transitive dependency", "@repo/schemas"],
    ["a dependency inside a cycle", "@repo/loop"],
  ])("releases when it affects %s", (_, name) => {
    expect(releases(["bun.lock"], { affected: [name] })).toBe(true);
  });

  it.each([
    ["nothing", []],
    ["another app", ["blog"]],
    ["an app sharing the name's prefix", ["daemon-mobile"]],
    ["only packages the app does not use", ["@repo/ui", "@repo/native"]],
  ])("does not release when it affects %s", (_, affected) => {
    expect(releases(["bun.lock"], { affected })).toBe(false);
  });

  it("does not release for a listed package no released app depends on", () => {
    expect(
      releases(["bun.lock"], {
        paths: [...daemonPaths, "packages/ui/**"],
        affected: ["@repo/ui"],
      }),
    ).toBe(false);
  });

  it("releases when one of several affected packages is relevant", () => {
    expect(
      releases(["bun.lock"], { affected: ["blog", "@repo/ui", "@repo/core"] }),
    ).toBe(true);
  });

  it("releases when the affected packages are unknown", () => {
    expect(releases(["bun.lock"], { affected: null })).toBe(true);
  });

  it("is irrelevant to a workflow that does not list it", () => {
    const paths = ["apps/daemon/**"];
    expect(releases(["bun.lock"], { paths, affected: ["daemon"] })).toBe(false);
    expect(releases(["bun.lock"], { paths, affected: null })).toBe(false);
  });

  it("does not use the analysis when bun.lock did not change", () => {
    const changed = ["apps/blog/page.tsx"];
    expect(releases(changed, { affected: ["daemon"] })).toBe(false);
    expect(releases(changed, { affected: null })).toBe(false);
  });

  it("does not hold back another matching file", () => {
    const changed = ["bun.lock", "apps/daemon/main.ts"];
    expect(releases(changed, { affected: ["blog"] })).toBe(true);
    expect(releases(changed.toReversed(), { affected: ["blog"] })).toBe(true);
  });

  it("does not release beside files that match nothing", () => {
    expect(
      releases(["apps/blog/package.json", "bun.lock", "apps/daemon/NOTES.md"], {
        affected: ["blog"],
      }),
    ).toBe(false);
  });

  it("releases for any of several released apps", () => {
    const paths = ["apps/daemon/**", "apps/metadata/**", "bun.lock"];
    for (const name of ["daemon", "@repo/schemas", "metadata", "@repo/native"])
      expect(releases(["bun.lock"], { paths, affected: [name] })).toBe(true);
    expect(
      releases(["bun.lock"], { paths, affected: ["blog", "@repo/ui"] }),
    ).toBe(false);
  });
});

describe("selectRelease for scoped inputs", () => {
  const schema = "packages/schemas/src/stream/sports.ts";

  it("releases when an importer matches the paths", () => {
    expect(
      releases([schema], { scoped: { [schema]: ["apps/daemon/score.ts"] } }),
    ).toBe(true);
    expect(
      releases([schema], {
        scoped: { [schema]: ["apps/blog/a.ts", "packages/core/score.ts"] },
      }),
    ).toBe(true);
  });

  it("does not release when no importer matches, though the file does", () => {
    expect(releases([schema])).toBe(true);
    expect(
      releases([schema], {
        scoped: { [schema]: ["apps/blog/a.ts", "apps/daemon-mobile/b.ts"] },
      }),
    ).toBe(false);
  });

  it("does not release for a file nothing imports", () => {
    expect(releases([schema], { scoped: { [schema]: [] } })).toBe(false);
  });

  it("counts a file outside the map as itself", () => {
    const other = "packages/schemas/src/index.ts";
    expect(releases([other], { scoped: { [schema]: [] } })).toBe(true);
    expect(releases([other], { scoped: {} })).toBe(true);
  });

  it("ignores entries for files that did not change", () => {
    expect(
      releases(["apps/blog/page.tsx"], {
        scoped: { [schema]: ["apps/daemon/score.ts"] },
      }),
    ).toBe(false);
  });

  it("decides each scoped file by its own importers", () => {
    const second = "packages/schemas/src/stream/films.ts";
    const scoped = {
      [schema]: ["apps/blog/a.ts"],
      [second]: ["apps/daemon/films.ts"],
    };
    expect(releases([schema, second], { scoped })).toBe(true);
    expect(releases([schema], { scoped })).toBe(false);
  });

  it("does not hold back another matching file", () => {
    const scoped = { [schema]: [] };
    expect(releases([schema, "apps/daemon/main.ts"], { scoped })).toBe(true);
    expect(releases(["apps/daemon/main.ts", schema], { scoped })).toBe(true);
    expect(
      releases([schema, "bun.lock"], { scoped, affected: ["@repo/core"] }),
    ).toBe(true);
  });

  it("does not release for a change made only of irrelevant parts", () => {
    expect(
      releases(
        ["bun.lock", schema, "apps/daemon/AGENTS.md", "apps/blog/page.tsx"],
        { scoped: { [schema]: ["apps/blog/a.ts"] }, affected: ["blog"] },
      ),
    ).toBe(false);
  });
});

describe("release-select CLI", () => {
  let directory: string;
  let base: string;
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
  };

  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: directory, env },
    );
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };

  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };

  const cli = (...args: string[]) => {
    const result = Bun.spawnSync(
      [process.execPath, "scripts/ci/release-select.ts", ...args],
      { cwd: directory, env },
    );
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  };

  const stdout = (...args: string[]) => {
    const { exitCode, stdout, stderr } = cli(...args);
    if (exitCode !== 0) throw new Error(`exited ${exitCode}: ${stderr}`);
    return stdout.trimEnd();
  };

  /** Runs the selector over the commits `change` makes on top of the base. */
  const afterChange = (change: () => void) => {
    git("checkout", "--quiet", "-B", "change", base);
    change();
    git("add", "--all");
    git("commit", "--quiet", "-m", "change");
    return stdout("release-daemon", "--base", base);
  };

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "release-select-"));
    write(
      "package.json",
      JSON.stringify({ name: "root", workspaces: ["apps/*", "packages/*"] }),
    );
    write(
      "apps/daemon/package.json",
      JSON.stringify({
        name: "daemon",
        dependencies: { "@repo/schemas": "workspace:*" },
      }),
    );
    write(
      "apps/daemon/main.ts",
      'import { score } from "@repo/schemas/stream/sports";\nconsole.log(score);\n',
    );
    write("apps/blog/package.json", JSON.stringify({ name: "blog" }));
    write("apps/blog/page.ts", "export const page = 1;\n");
    write(
      "packages/schemas/package.json",
      JSON.stringify({ name: "@repo/schemas" }),
    );
    write(
      "packages/schemas/src/stream/sports.ts",
      "export const score = 0;\nexport const other = 0;\n",
    );
    write(
      ".github/workflows/release-daemon.yml",
      `name: Release daemon
on:
  push:
    branches: [main]
    paths:
      - "apps/daemon/**"
      - "packages/schemas/**"
      - "bun.lock"
      - "package.json"
jobs: {}
`,
    );
    for (const name of readdirSync(import.meta.dir)) {
      if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
        mkdirSync(join(directory, "scripts/ci"), { recursive: true });
        copyFileSync(
          join(import.meta.dir, name),
          join(directory, "scripts/ci", name),
        );
      }
    }
    git("init", "--quiet");
    git("add", ".");
    git("commit", "--quiet", "-m", "base");
    base = git("rev-parse", "HEAD");
  });

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("releases without a base", () => {
    expect(stdout("release-daemon")).toBe("any=true");
  }, 30_000);

  it.each(["", "0".repeat(40), "deadbeef".repeat(5)])(
    "releases for the base %j",
    (sha) => {
      expect(stdout("release-daemon", "--base", sha)).toBe("any=true");
    },
    30_000,
  );

  it("does not release when the base is the current commit", () => {
    const head = git("rev-parse", "HEAD");
    expect(stdout("release-daemon", "--base", head)).toBe("any=false");
  }, 30_000);

  it("does not release for a commit to an unrelated path", () => {
    expect(
      afterChange(() => write("apps/blog/page.ts", "export const page = 2;\n")),
    ).toBe("any=false");
  }, 30_000);

  it("releases for a commit to a listed path", () => {
    expect(afterChange(() => write("apps/daemon/extra.ts", "export {};"))).toBe(
      "any=true",
    );
  }, 30_000);

  it("releases for a schema the released app imports", () => {
    expect(
      afterChange(() =>
        write(
          "packages/schemas/src/stream/sports.ts",
          "export const score = 1;\nexport const other = 0;\n",
        ),
      ),
    ).toBe("any=true");
  }, 30_000);

  it("sees every commit since the base, not only the last", () => {
    expect(
      afterChange(() => {
        write("apps/daemon/extra.ts", "export {};");
        git("add", ".");
        git("commit", "--quiet", "-m", "listed");
        write("apps/blog/page.ts", "export const page = 3;\n");
      }),
    ).toBe("any=true");
  }, 30_000);

  it("releases when a listed file is deleted", () => {
    expect(
      afterChange(() => rmSync(join(directory, "apps/daemon/main.ts"))),
    ).toBe("any=true");
  }, 30_000);

  it("releases when a listed file moves to an unlisted path", () => {
    expect(
      afterChange(() =>
        renameSync(
          join(directory, "apps/daemon/main.ts"),
          join(directory, "apps/blog/moved.ts"),
        ),
      ),
    ).toBe("any=true");
  }, 30_000);

  it("releases for a listed file whose name is not ASCII", () => {
    expect(afterChange(() => write("apps/daemon/café.ts", "export {};"))).toBe(
      "any=true",
    );
  }, 30_000);

  it.each([
    ["no arguments", []],
    ["a base but no workflow name", ["--base", "0".repeat(40)]],
    ["an unknown workflow", ["release-nope"]],
    [
      "an unknown workflow and a base",
      ["release-nope", "--base", "0".repeat(40)],
    ],
  ])(
    "fails without an answer for %s",
    (_, args) => {
      const { exitCode, stdout } = cli(...args);
      expect(exitCode).not.toBe(0);
      expect(stdout).not.toMatch(/^any=/m);
    },
    30_000,
  );
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const record = (value: unknown, what: string) => {
  if (!isRecord(value)) throw new Error(`${what} is not a mapping`);
  return value;
};

const needsOf = (job: Record<string, unknown>) =>
  [job.needs ?? []].flat().map(String);

/** Whether an `if` can only hold when `clause` does: a top-level `&&` operand. */
const requires = (condition: unknown, clause: string) => {
  const text = String(condition ?? "")
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  const operands: string[] = [""];
  let depth = 0;
  for (const token of text.match(/&&|\|\||'(?:[^']|'')*'|[\s\S]/g) ?? []) {
    if (token === "(") depth++;
    if (token === ")") depth--;
    if (depth === 0 && token === "||") return false;
    if (depth === 0 && token === "&&") operands.push("");
    else operands[operands.length - 1] += token;
  }
  return operands.some(
    (operand) => operand.replace(/\s+/g, " ").trim() === clause,
  );
};

describe.each([
  "release-cloud",
  "release-deploy-agent",
  "release-forge-health",
  "release-markets-relay",
  "release-cloud-terminal",
  "release-vivado",
  "release-host-jobs",
])("%s.yml", (name) => {
  const text = readFileSync(
    join(import.meta.dir, "../../.github/workflows", `${name}.yml`),
    "utf8",
  );
  const workflow = record(Bun.YAML.parse(text), name);
  const jobs = new Map(
    Object.entries(record(workflow.jobs, "jobs")).map(([id, job]) => [
      id,
      record(job, id),
    ]),
  );
  const others = [...jobs].filter(([id]) => id !== "select");

  it("exposes its push paths to the selector", () => {
    const push = record(record(workflow.on, "on").push, "push");
    expect(push.paths).toEqual(releasePaths(text));
  });

  it("asks the selector about itself", () => {
    const select = record(jobs.get("select"), "select");
    expect(select.uses).toBe("./.github/workflows/release-select.yml");
    expect(record(select.with, "with").workflow).toBe(name);
  });

  it("puts every other job behind the selector", () => {
    const behind = (id: string, seen: string[] = []): boolean =>
      needsOf(jobs.get(id) ?? {}).some(
        (need) =>
          need === "select" ||
          (!seen.includes(need) && behind(need, [...seen, id])),
      );
    expect(others.length).toBeGreaterThan(0);
    expect(others.map(([id]) => id).filter((id) => !behind(id))).toEqual([]);
  });

  it("runs the jobs needing the selector only when it says true", () => {
    const direct = others.filter(([, job]) => needsOf(job).includes("select"));
    expect(direct.length).toBeGreaterThan(0);
    expect(
      direct
        .filter(
          ([, job]) => !requires(job.if, "needs.select.outputs.any == 'true'"),
        )
        .map(([id, job]) => `${id}: ${job.if}`),
    ).toEqual([]);
  });

  it("queues releases without cancelling any", () => {
    const concurrency = record(workflow.concurrency, "concurrency");
    expect(concurrency["cancel-in-progress"]).toBe(false);
    expect(concurrency.queue).toBe("max");
  });
});
