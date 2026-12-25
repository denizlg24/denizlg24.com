import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  changedDependencies,
  readDependencyHashes,
} from "./terraform-lockfile";
import {
  dependencyClosure,
  discoverPackages,
  discoverWorkspaces,
  format,
  selectWorkspaces,
  type TerraformWorkspace,
} from "./terraform-select";

type Files = Record<string, string>;

const tree = (files: Files) => new Map(Object.entries(files));

const manifest = (fields: Record<string, unknown>) => JSON.stringify(fields);

const infra = (app: string, fields: Record<string, unknown>): Files => ({
  [`apps/${app}/infra/main.tf`]: "",
  [`apps/${app}/infra/workspace.json`]: manifest(fields),
});

const workspaceIn = (
  directory: string,
  fields: Record<string, unknown>,
): Files => ({
  [`${directory}/main.tf`]: "",
  [`${directory}/workspace.json`]: manifest(fields),
});

const root = manifest({
  name: "root",
  workspaces: ["apps/*", "apps/nutrition/frontend", "packages/*"],
});

/**
 * shop -> ui -> tokens and shop -> config; blog has no workspace dependencies;
 * gopher has no package.json. shop-mobile, ui-kit, unrelated and dz only sit
 * beside them.
 */
const repo: Files = {
  "package.json": root,
  "apps/shop/package.json": manifest({
    name: "shop",
    dependencies: { "@repo/ui": "workspace:*", zod: "4.0.0" },
    devDependencies: { "@repo/config": "workspace:*" },
  }),
  ...infra("shop", {
    workspace: "shop-prod",
    paths: ["infra/compose/*.yml", "docs/shop/**"],
    migrates: "shop-db",
  }),
  "apps/blog/package.json": manifest({ name: "blog" }),
  ...infra("blog", { workspace: "blog-prod" }),
  "apps/gopher/go.mod": "module gopher",
  ...infra("gopher", { workspace: "gopher-prod" }),
  "apps/shop-mobile/package.json": manifest({ name: "shop-mobile" }),
  "apps/dz/package.json": manifest({ name: "dz" }),
  "packages/ui/package.json": manifest({
    name: "@repo/ui",
    peerDependencies: { "@repo/tokens": "workspace:^" },
  }),
  "packages/tokens/package.json": manifest({ name: "@repo/tokens" }),
  "packages/config/package.json": manifest({ name: "@repo/config" }),
  "packages/ui-kit/package.json": manifest({ name: "@repo/ui-kit" }),
  "packages/unrelated/package.json": manifest({ name: "@repo/unrelated" }),
};

const everything = ["blog-prod", "gopher-prod", "shop-prod"];

const selected = (
  changed: string[],
  affected: string[] | null = [],
  files: Files = repo,
) =>
  selectWorkspaces(
    discoverWorkspaces(tree(files)),
    discoverPackages(tree(files)),
    changed,
    affected === null ? null : new Set(affected),
  )
    .workspaces.map((workspace) => workspace.name)
    .sort();

const closure = (app: string, files: Files) =>
  dependencyClosure(app, discoverPackages(tree(files)))
    .map((pkg) => pkg.name)
    .sort();

describe("discoverWorkspaces", () => {
  it("reads every field of a workspace", () => {
    expect(
      discoverWorkspaces(
        tree(
          infra("shop", {
            workspace: "shop-prod",
            paths: ["infra/compose/*.yml"],
            migrates: "shop-db",
          }),
        ),
      ),
    ).toEqual([
      {
        name: "shop-prod",
        appDirectory: "apps/shop",
        directory: "apps/shop/infra",
        paths: ["infra/compose/*.yml"],
        migrates: "shop-db",
      },
    ]);
  });

  it("defaults paths to none and migrates to null", () => {
    expect(
      discoverWorkspaces(tree(infra("blog", { workspace: "blog-prod" }))),
    ).toEqual([
      {
        name: "blog-prod",
        appDirectory: "apps/blog",
        directory: "apps/blog/infra",
        paths: [],
        migrates: null,
      },
    ]);
  });

  it("orders workspaces by directory, not by name or tree order", () => {
    const files = {
      ...infra("charlie", { workspace: "aa" }),
      ...infra("alpha", { workspace: "cc" }),
      ...infra("bravo", { workspace: "bb" }),
    };
    expect(discoverWorkspaces(tree(files)).map((w) => w.directory)).toEqual([
      "apps/alpha/infra",
      "apps/bravo/infra",
      "apps/charlie/infra",
    ]);
  });

  it("finds one workspace however many .tf files it has", () => {
    const files = {
      ...infra("shop", { workspace: "shop-prod" }),
      "apps/shop/infra/variables.tf": "",
      "apps/shop/infra/modules/site/main.tf": "",
    };
    expect(discoverWorkspaces(tree(files))).toHaveLength(1);
  });

  it("finds none in an empty tree or one without infra files", () => {
    expect(discoverWorkspaces(tree({}))).toEqual([]);
    expect(
      discoverWorkspaces(
        tree({ "package.json": root, "apps/web/package.json": "{}" }),
      ),
    ).toEqual([]);
  });

  it.each([
    "packages/ui/infra",
    "infra/platform",
    "apps/shop/server/infra",
    "apps/infra",
  ])("does not take %s for a workspace", (directory) => {
    expect(
      discoverWorkspaces(
        tree({
          [`${directory}/main.tf`]: "",
          [`${directory}/workspace.json`]: manifest({ workspace: "shop" }),
        }),
      ),
    ).toEqual([]);
  });

  it("refuses .tf files without a workspace.json", () => {
    expect(() =>
      discoverWorkspaces(tree({ "apps/shop/infra/main.tf": "" })),
    ).toThrow();
  });

  it.each([
    "apps/shop/infra/README.md",
    "apps/shop/infra/prod.tfvars",
    "apps/shop/infra/modules/site/main.tf",
  ])("refuses a workspace.json whose only company is %s", (path) => {
    expect(() =>
      discoverWorkspaces(
        tree({
          "apps/shop/infra/workspace.json": manifest({ workspace: "shop" }),
          [path]: "",
        }),
      ),
    ).toThrow();
  });

  it.each([
    ["empty text", ""],
    ["broken JSON", '{"workspace": "shop"'],
    ["null", "null"],
    ["a list", "[]"],
    ["a string", '"shop"'],
    ["a number", "3"],
  ])("refuses a workspace.json holding %s", (_, text) => {
    expect(() =>
      discoverWorkspaces(
        tree({
          "apps/shop/infra/main.tf": "",
          "apps/shop/infra/workspace.json": text,
        }),
      ),
    ).toThrow();
  });

  it.each([
    ["an unknown key", { workspace: "shop", path: [] }],
    ["no workspace", { paths: [] }],
    ["a workspace that is not a string", { workspace: 12 }],
    ["paths that is a string", { workspace: "shop", paths: "docs/**" }],
    ["paths with a non-string", { workspace: "shop", paths: ["docs/**", 1] }],
    ["migrates that is not a string", { workspace: "shop", migrates: true }],
  ])("refuses a workspace.json with %s", (_, fields) => {
    expect(() => discoverWorkspaces(tree(infra("shop", fields)))).toThrow();
  });

  it.each(["ab", "a1", "a-", "shop-prod-2", `a${"b".repeat(62)}`])(
    "accepts the workspace name %s",
    (workspace) => {
      expect(
        discoverWorkspaces(tree(infra("shop", { workspace })))[0]?.name,
      ).toBe(workspace);
    },
  );

  it.each([
    "",
    "a",
    `a${"b".repeat(63)}`,
    "1shop",
    "-shop",
    "Shop",
    "shoP",
    "shop_prod",
    "shop prod",
    "shop.prod",
    "shop\n",
  ])("refuses the workspace name %j", (workspace) => {
    expect(() =>
      discoverWorkspaces(tree(infra("shop", { workspace }))),
    ).toThrow();
  });

  it("refuses two directories with the same name", () => {
    expect(() =>
      discoverWorkspaces(
        tree({
          ...infra("shop", { workspace: "same" }),
          ...infra("blog", { workspace: "same" }),
        }),
      ),
    ).toThrow();
  });
});

describe("discoverWorkspaces in infra-<suffix>", () => {
  it("finds infra and infra-<suffix> of one app", () => {
    const files = {
      ...workspaceIn("apps/shop/infra-worker", {
        workspace: "shop-worker",
        paths: ["docs/worker/**"],
        migrates: "worker-db",
      }),
      ...workspaceIn("apps/shop/infra", { workspace: "shop-prod" }),
    };
    expect(discoverWorkspaces(tree(files))).toEqual([
      {
        name: "shop-prod",
        appDirectory: "apps/shop",
        directory: "apps/shop/infra",
        paths: [],
        migrates: null,
      },
      {
        name: "shop-worker",
        appDirectory: "apps/shop",
        directory: "apps/shop/infra-worker",
        paths: ["docs/worker/**"],
        migrates: "worker-db",
      },
    ]);
  });

  it.each(["infra-worker", "infra-2", "infra-eu-west-1", "infra-x"])(
    "finds %s in an app without an infra directory",
    (name) => {
      const directory = `apps/shop/${name}`;
      expect(
        discoverWorkspaces(tree(workspaceIn(directory, { workspace: "shop" }))),
      ).toEqual([
        {
          name: "shop",
          appDirectory: "apps/shop",
          directory,
          paths: [],
          migrates: null,
        },
      ]);
    },
  );

  it.each([
    "apps/shop/infrastructure",
    "apps/shop/infra_x",
    "apps/shop/infra-",
    "apps/shop/infra-Worker",
    "apps/shop/infra-a_b",
    "apps/shop/infra-a.b",
    "apps/shop/my-infra-worker",
    "apps/shop/server/infra-worker",
    "apps/shop/infra-worker/modules/site",
    "apps/shop/infra/infra-worker",
    "apps/infra-worker",
    "packages/ui/infra-x",
    "infra-worker",
  ])("does not take %s for a workspace", (directory) => {
    expect(
      discoverWorkspaces(tree(workspaceIn(directory, { workspace: "shop" }))),
    ).toEqual([]);
    // Nor for half of one.
    expect(discoverWorkspaces(tree({ [`${directory}/main.tf`]: "" }))).toEqual(
      [],
    );
  });

  it("ignores files nested below a workspace directory", () => {
    const files = {
      ...workspaceIn("apps/shop/infra-worker", { workspace: "shop-worker" }),
      ...workspaceIn("apps/shop/infra-worker/modules/site", {
        workspace: "shop-worker",
      }),
    };
    expect(
      discoverWorkspaces(tree(files)).map(({ directory }) => directory),
    ).toEqual(["apps/shop/infra-worker"]);
  });

  it.each([
    ["main.tf", "workspace.json"],
    ["workspace.json", "main.tf"],
  ])("refuses a %s whose %s is only in the sibling directory", (own, other) => {
    const shop = workspaceIn("apps/shop/infra", { workspace: "shop-prod" });
    const text = own === "main.tf" ? "" : manifest({ workspace: "worker" });
    expect(() =>
      discoverWorkspaces(
        tree({ ...shop, [`apps/shop/infra-worker/${own}`]: text }),
      ),
    ).toThrow();
    expect(() =>
      discoverWorkspaces(
        tree({
          [`apps/shop/infra/${own}`]: text,
          [`apps/shop/infra-worker/${other}`]:
            other === "main.tf" ? "" : manifest({ workspace: "worker" }),
        }),
      ),
    ).toThrow();
  });

  it.each([
    ["an unknown key", { workspace: "worker", path: [] }],
    ["no workspace", {}],
    ["a bad name", { workspace: "Worker" }],
    ["paths that is a string", { workspace: "worker", paths: "docs/**" }],
    ["migrates that is not a string", { workspace: "worker", migrates: 1 }],
  ])("refuses a workspace.json with %s", (_, fields) => {
    expect(() =>
      discoverWorkspaces(tree(workspaceIn("apps/shop/infra-worker", fields))),
    ).toThrow();
  });

  it.each(["apps/shop/infra", "apps/shop/infra-jobs", "apps/blog/infra"])(
    "refuses the name already used in %s",
    (directory) => {
      expect(() =>
        discoverWorkspaces(
          tree({
            ...workspaceIn("apps/shop/infra-worker", { workspace: "same" }),
            ...workspaceIn(directory, { workspace: "same" }),
          }),
        ),
      ).toThrow();
    },
  );
});

describe("discoverPackages", () => {
  const packages = (files: Files) =>
    discoverPackages(tree(files))
      .map(({ name, directory }) => `${name} ${directory}`)
      .sort();

  it("returns the packages the root globs match, nested ones included", () => {
    expect(
      packages({
        "package.json": root,
        "apps/nutrition/package.json": manifest({ name: "nutrition" }),
        "apps/nutrition/frontend/package.json": manifest({
          name: "nutrition-frontend",
        }),
        "packages/ui/package.json": manifest({ name: "@repo/ui" }),
      }),
    ).toEqual([
      "@repo/ui packages/ui",
      "nutrition apps/nutrition",
      "nutrition-frontend apps/nutrition/frontend",
    ]);
  });

  it("leaves out manifests the globs do not match", () => {
    expect(
      packages({
        "package.json": root,
        "apps/web/package.json": manifest({ name: "web" }),
        "apps/web/frontend/package.json": manifest({ name: "nested" }),
        "packages/ui/fixtures/app/package.json": manifest({ name: "fixture" }),
        "tools/lint/package.json": manifest({ name: "lint" }),
      }),
    ).toEqual(["web apps/web"]);
  });
});

describe("dependencyClosure", () => {
  it.each([
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ])("follows workspace %s of the app and of its packages", (field) => {
    expect(
      closure("apps/shop", {
        "package.json": root,
        "apps/shop/package.json": manifest({
          name: "shop",
          [field]: { "@repo/near": "workspace:*" },
        }),
        "packages/near/package.json": manifest({
          name: "@repo/near",
          [field]: { "@repo/far": "workspace:^" },
        }),
        "packages/far/package.json": manifest({ name: "@repo/far" }),
        "packages/other/package.json": manifest({ name: "@repo/other" }),
      }),
    ).toEqual(["@repo/far", "@repo/near", "shop"]);
  });

  it("ignores dependencies that are not workspace: ones", () => {
    expect(
      closure("apps/shop", {
        "package.json": root,
        "apps/shop/package.json": manifest({
          name: "shop",
          dependencies: { zod: "4.0.0", "@repo/ui": "1.0.0" },
        }),
        "packages/ui/package.json": manifest({ name: "@repo/ui" }),
      }),
    ).toEqual(["shop"]);
  });

  it("starts from every package under the app directory", () => {
    expect(
      closure("apps/nutrition", {
        "package.json": root,
        "apps/nutrition/package.json": manifest({ name: "nutrition" }),
        "apps/nutrition/frontend/package.json": manifest({
          name: "nutrition-frontend",
          dependencies: { "@repo/ui": "workspace:*" },
        }),
        "packages/ui/package.json": manifest({ name: "@repo/ui" }),
      }),
    ).toEqual(["@repo/ui", "nutrition", "nutrition-frontend"]);
  });

  it("does not take a directory sharing the app's name prefix", () => {
    expect(
      closure("apps/macros", {
        "package.json": root,
        "apps/macros/package.json": manifest({ name: "macros" }),
        "apps/macros-mobile/package.json": manifest({ name: "macros-mobile" }),
      }),
    ).toEqual(["macros"]);
  });

  it("terminates on a cycle and lists each package once", () => {
    expect(
      closure("apps/shop", {
        "package.json": root,
        "apps/shop/package.json": manifest({
          name: "shop",
          dependencies: { "@repo/a": "workspace:*", "@repo/b": "workspace:*" },
        }),
        "packages/a/package.json": manifest({
          name: "@repo/a",
          dependencies: { "@repo/b": "workspace:*" },
        }),
        "packages/b/package.json": manifest({
          name: "@repo/b",
          dependencies: { "@repo/a": "workspace:*", "@repo/b": "workspace:*" },
        }),
      }),
    ).toEqual(["@repo/a", "@repo/b", "shop"]);
  });

  it.each(["apps/shop", "packages/ui"])(
    "throws when %s depends on a workspace package that does not exist",
    (directory) => {
      const files: Files = {
        "package.json": root,
        "apps/shop/package.json": manifest({
          name: "shop",
          dependencies: { "@repo/ui": "workspace:*" },
        }),
        "packages/ui/package.json": manifest({ name: "@repo/ui" }),
      };
      files[`${directory}/package.json`] = manifest({
        name: directory === "apps/shop" ? "shop" : "@repo/ui",
        dependencies: { "@repo/gone": "workspace:*" },
        devDependencies:
          directory === "apps/shop" ? { "@repo/ui": "workspace:*" } : {},
      });
      expect(() => closure("apps/shop", files)).toThrow();
    },
  );

  it("is empty for an app without a package.json", () => {
    expect(closure("apps/gopher", repo)).toEqual([]);
  });
});

describe("selectWorkspaces", () => {
  it.each([
    ["the app", "apps/shop/server.ts"],
    ["the app's infra", "apps/shop/infra/main.tf"],
    ["the workspace manifest", "apps/shop/infra/workspace.json"],
    ["a file deep in the app", "apps/shop/src/a/b/c.ts"],
    ["a direct dependency", "packages/ui/src/button.tsx"],
    ["a dev dependency", "packages/config/index.ts"],
    ["a transitive dependency", "packages/tokens/tokens.css"],
    ["a file matching a manifest glob", "infra/compose/docker.yml"],
    ["a file deep under a manifest glob", "docs/shop/a/b/flow.txt"],
  ])("selects the workspace for a change to %s", (_, path) => {
    expect(selected([path])).toEqual(["shop-prod"]);
  });

  it("selects an app without a package.json for its own files", () => {
    expect(selected(["apps/gopher/main.go"])).toEqual(["gopher-prod"]);
  });

  it("selects every workspace that shares a changed package", () => {
    const files = {
      ...repo,
      "apps/blog/package.json": manifest({
        name: "blog",
        dependencies: { "@repo/tokens": "workspace:*" },
      }),
    };
    expect(selected(["packages/tokens/tokens.css"], [], files)).toEqual([
      "blog-prod",
      "shop-prod",
    ]);
  });

  it.each([
    "apps/shop/README.md",
    "apps/shop/infra/README.md",
    "packages/ui/DESIGN.md",
    "README.md",
  ])("ignores the documentation change %s", (path) => {
    expect(selected([path])).toEqual([]);
  });

  it("honours a .md change that a manifest glob matches", () => {
    expect(selected(["docs/shop/guide.md"])).toEqual(["shop-prod"]);
    const files = {
      ...repo,
      ...infra("blog", {
        workspace: "blog-prod",
        paths: ["apps/blog/content/*.md"],
      }),
    };
    expect(selected(["apps/blog/content/post.md"], [], files)).toEqual([
      "blog-prod",
    ]);
    expect(selected(["apps/blog/NOTES.md"], [], files)).toEqual([]);
  });

  it("still sees a code change listed after documentation", () => {
    expect(selected(["apps/shop/README.md", "apps/shop/server.ts"])).toEqual([
      "shop-prod",
    ]);
  });

  it.each([
    "apps/dz/src/main.ts",
    "packages/unrelated/index.ts",
    "apps/shop-mobile/app.tsx",
    "packages/ui-kit/index.ts",
    "infra/compose/nested/docker.yml",
    "infra/compose/docker.yaml",
    "docs/shop-notes/plan.txt",
    ".github/workflows/terraform.yml",
    ".github/workflows/ci.yml",
    "scripts/ci/terraform-select.ts",
    "scripts/ci/select_checks.py",
  ])("selects nothing for %s", (path) => {
    expect(selected([path])).toEqual([]);
  });

  it("selects nothing when nothing changed", () => {
    expect(selected([])).toEqual([]);
    expect(selected([], null)).toEqual([]);
  });

  it.each([
    "package.json",
    "turbo.json",
    "bunfig.toml",
    ".npmrc",
    ".dockerignore",
    "patches/next@16.3.0.patch",
    "patches/nested/zod.patch",
  ])("selects every workspace for a change to the root's %s", (path) => {
    expect(selected([path])).toEqual(everything);
  });

  it.each([
    "apps/dz/package.json",
    "apps/dz/turbo.json",
    "packages/unrelated/.npmrc",
    "apps/shop-mobile/.dockerignore",
    "packages/unrelated/patches/zod.patch",
  ])("does not take %s for a root file", (path) => {
    expect(selected([path])).toEqual([]);
  });

  it("selects for bun.lock only the workspaces turbo reports", () => {
    expect(selected(["bun.lock"], ["blog"])).toEqual(["blog-prod"]);
    expect(selected(["bun.lock"], ["@repo/tokens"])).toEqual(["shop-prod"]);
    expect(selected(["bun.lock"], ["shop", "blog"])).toEqual([
      "blog-prod",
      "shop-prod",
    ]);
  });

  it("selects nothing for bun.lock when no closure is affected", () => {
    expect(selected(["bun.lock"], [])).toEqual([]);
    expect(
      selected(["bun.lock"], ["dz", "shop-mobile", "@repo/ui-kit"]),
    ).toEqual([]);
  });

  it("selects for an unanalysed bun.lock every workspace with packages", () => {
    expect(selected(["bun.lock"], null)).toEqual(["blog-prod", "shop-prod"]);
  });

  it("does not consult the lockfile analysis when bun.lock is unchanged", () => {
    expect(selected(["apps/dz/src/main.ts"], ["shop"])).toEqual([]);
    expect(selected(["apps/dz/src/main.ts"], null)).toEqual([]);
  });

  it("combines every reason to select, in any order", () => {
    const changed = [
      "apps/gopher/main.go",
      "apps/shop/README.md",
      "bun.lock",
      "apps/dz/src/main.ts",
      "packages/tokens/tokens.css",
    ];
    expect(selected(changed, ["blog"])).toEqual(everything);
    expect(selected(changed.toReversed(), ["blog"])).toEqual(everything);
    expect(selected(changed, [])).toEqual(["gopher-prod", "shop-prod"]);
  });

  it("returns the discovered workspace unchanged", () => {
    const workspaces = discoverWorkspaces(tree(repo));
    const shop = workspaces.filter((w) => w.name === "shop-prod");
    expect(shop).toHaveLength(1);
    expect(
      selectWorkspaces(
        workspaces,
        discoverPackages(tree(repo)),
        ["apps/shop/server.ts"],
        new Set(),
      ).workspaces,
    ).toEqual(shop);
  });
});

describe("selectWorkspaces with infra and infra-<suffix>", () => {
  const files: Files = {
    ...repo,
    ...workspaceIn("apps/shop/infra-worker", {
      workspace: "shop-worker",
      paths: ["docs/worker/**"],
    }),
  };
  const both = ["shop-prod", "shop-worker"];

  it.each([
    "apps/shop/server.ts",
    "apps/shop/infra/main.tf",
    "apps/shop/infra/workspace.json",
    "apps/shop/infra-worker/main.tf",
    "apps/shop/infra-worker/workspace.json",
    "apps/shop/infra-worker/modules/site/main.tf",
    "apps/shop/infrastructure/main.tf",
    "packages/ui/src/button.tsx",
    "packages/tokens/tokens.css",
  ])("selects both for a change to %s", (path) => {
    expect(selected([path], [], files)).toEqual(both);
  });

  it.each([
    "apps/shop/README.md",
    "apps/shop/infra/README.md",
    "apps/shop/infra-worker/README.md",
    "apps/shop-mobile/infra-worker.ts",
    "packages/ui-kit/infra-x/main.tf",
  ])("selects neither for %s", (path) => {
    expect(selected([path], [], files)).toEqual([]);
  });

  it("applies a manifest glob only to the workspace that declares it", () => {
    expect(selected(["docs/worker/guide.md"], [], files)).toEqual([
      "shop-worker",
    ]);
    expect(selected(["docs/shop/guide.md"], [], files)).toEqual(["shop-prod"]);
  });

  it("selects both for a lockfile change that reaches the app", () => {
    expect(selected(["bun.lock"], ["@repo/tokens"], files)).toEqual(both);
    expect(selected(["bun.lock"], ["blog"], files)).toEqual(["blog-prod"]);
    expect(selected(["bun.lock"], null, files)).toEqual(["blog-prod", ...both]);
  });

  it("selects both among everything for a root file", () => {
    expect(selected(["turbo.json"], [], files)).toEqual([
      ...everything,
      "shop-worker",
    ]);
  });
});

const parseLines = (lines: string[]) => {
  const values = new Map(
    lines.map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)] as const;
    }),
  );
  return {
    keys: [...values.keys()].sort(),
    any: values.get("any"),
    matrix: JSON.parse(values.get("matrix") ?? "null"),
  };
};

describe("format", () => {
  const shop: TerraformWorkspace = {
    name: "shop-prod",
    appDirectory: "apps/shop",
    directory: "apps/shop/infra",
    paths: ["docs/shop/**"],
    migrates: "shop-db",
  };

  it("lists each workspace with its infra directory", () => {
    const blog: TerraformWorkspace = {
      name: "blog-prod",
      appDirectory: "apps/blog",
      directory: "apps/blog/infra",
      paths: [],
      migrates: null,
    };
    const lines = format({ workspaces: [blog, shop], reason: "changed" });
    expect(parseLines(lines)).toEqual({
      keys: ["any", "matrix"],
      any: "true",
      matrix: {
        include: [
          {
            workspace: "blog-prod",
            directory: "apps/blog/infra",
            migrates: "",
          },
          {
            workspace: "shop-prod",
            directory: "apps/shop/infra",
            migrates: "shop-db",
          },
        ],
      },
    });
    for (const line of lines) expect(line).not.toContain("\n");
  });

  it("reports an empty selection as an empty matrix", () => {
    expect(
      format({ workspaces: [], reason: "nothing changed" }).sort(),
    ).toEqual(["any=false", 'matrix={"include":[]}']);
  });
});

describe("lockfile dependency comparison", () => {
  const snapshot = (root: string, stream: string) =>
    readDependencyHashes(
      JSON.stringify({
        globalCacheInputs: { hashOfExternalDependencies: root },
        tasks: [
          {
            package: "stream",
            hashOfExternalDependencies: stream,
            hash: "source-dependent",
          },
          { package: "forge", hashOfExternalDependencies: "same" },
        ],
      }),
    );

  it("uses resolved dependencies instead of a package's source hash", () => {
    const before = snapshot("root", "without-playwright");
    const after = snapshot("root", "with-playwright");
    expect(changedDependencies(before, after, ["stream", "forge"])).toEqual(
      new Set(["stream"]),
    );
  });

  it("falls back when the root or unparseable lockfile inputs change", () => {
    const before = snapshot("root", "same");
    expect(
      changedDependencies(before, snapshot("new-root", "same"), ["stream"]),
    ).toBeNull();
    expect(
      changedDependencies(before, readDependencyHashes("{}"), ["stream"]),
    ).toBeNull();
  });
});

describe("terraform-select CLI", () => {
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
      [process.execPath, "scripts/ci/terraform-select.ts", ...args],
      { cwd: directory, env },
    );
    const stdout = result.stdout.toString();
    return {
      exitCode: result.exitCode,
      output: stdout + result.stderr.toString(),
      stdout,
    };
  };

  const names = (...args: string[]) => {
    const { exitCode, output, stdout } = cli(...args);
    if (exitCode !== 0) throw new Error(`exited ${exitCode}: ${output}`);
    const lines = stdout
      .split("\n")
      .filter((line) => /^(any|matrix)=/.test(line));
    const { keys, any, matrix } = parseLines(lines);
    expect(keys).toEqual(["any", "matrix"]);
    const include: { workspace: string }[] = matrix.include;
    expect(any).toBe(String(include.length > 0));
    return include.map(({ workspace }) => workspace).sort();
  };

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "terraform-select-"));
    for (const [path, text] of Object.entries(repo)) write(path, text);
    mkdirSync(join(directory, "scripts/ci"), { recursive: true });
    for (const name of readdirSync(import.meta.dir)) {
      if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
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
    write("packages/tokens/tokens.css", ":root {}");
    write("apps/dz/main.ts", "");
    git("add", ".");
    git("commit", "--quiet", "-m", "change");
  });

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("selects from the commits since the base", () => {
    expect(names("--base", base)).toEqual(["shop-prod"]);
  }, 30_000);

  it("selects nothing when the base is the current commit", () => {
    expect(names("--base", git("rev-parse", "HEAD"))).toEqual([]);
  }, 30_000);

  it("selects everything without a base", () => {
    expect(names()).toEqual(everything);
  }, 30_000);

  it.each(["", "0".repeat(40), "deadbeef".repeat(5)])(
    "selects everything for the base %j",
    (sha) => {
      expect(names("--base", sha)).toEqual(everything);
    },
    30_000,
  );

  it("selects just the named workspace", () => {
    expect(names("--workspace", "blog-prod")).toEqual(["blog-prod"]);
  }, 30_000);

  it("refuses an unknown workspace and lists the known ones", () => {
    const { exitCode, output } = cli("--workspace", "nope");
    expect(exitCode).not.toBe(0);
    for (const name of everything) expect(output).toContain(name);
  }, 30_000);

  it("limits Stream schema changes to importers unless linked to the shared barrel", () => {
    git("checkout", "--quiet", "-b", "scoped-schemas");
    try {
      write(
        "packages/schemas/package.json",
        manifest({ name: "@repo/schemas" }),
      );
      for (const app of ["shop", "blog"]) {
        write(
          `apps/${app}/package.json`,
          manifest({
            name: app,
            dependencies: { "@repo/schemas": "workspace:*" },
          }),
        );
      }
      write(
        "apps/shop/score.ts",
        'import { score } from "@repo/schemas/stream/sports";',
      );
      write(
        "apps/blog/profile.ts",
        'import { profile } from "@repo/schemas/stream";',
      );
      const sports = "packages/schemas/src/stream/sports.ts";
      write(sports, "export const score = 0;");
      git("add", ".");
      git("commit", "--quiet", "-m", "add isolated schema exports");
      const scopedBase = git("rev-parse", "HEAD");
      write(sports, "export const score = 1;");
      git("commit", "--quiet", "-am", "change a Stream score");
      expect(names("--base", scopedBase)).toEqual(["shop-prod"]);

      write(
        "packages/schemas/src/index.ts",
        'export * from "./stream/sports";',
      );
      git("add", ".");
      git("commit", "--quiet", "-m", "add shared re-export");
      const sharedBase = git("rev-parse", "HEAD");
      write(sports, "export const score = 2;");
      git("commit", "--quiet", "-am", "change a shared score");
      expect(names("--base", sharedBase)).toEqual(["blog-prod", "shop-prod"]);
    } finally {
      git("checkout", "--quiet", "-");
    }
  }, 30_000);

  it("handles an app with infra and infra-<suffix>", () => {
    git("checkout", "--quiet", "-b", "worker");
    try {
      const worker = workspaceIn("apps/shop/infra-worker", {
        workspace: "shop-worker",
      });
      for (const [path, text] of Object.entries(worker)) write(path, text);
      git("add", ".");
      git("commit", "--quiet", "-m", "worker");
      const added = git("rev-parse", "HEAD");
      write("apps/shop/infra-worker/main.tf", "# changed");
      git("add", ".");
      git("commit", "--quiet", "-m", "change the worker");

      expect(names("--base", added)).toEqual(["shop-prod", "shop-worker"]);
      expect(names()).toEqual([...everything, "shop-worker"]);
      const { exitCode, stdout } = cli("--workspace", "shop-worker");
      expect(exitCode).toBe(0);
      expect(stdout).toContain('"apps/shop/infra-worker"');
      expect(stdout).not.toContain("shop-prod");
    } finally {
      git("checkout", "--quiet", "-");
    }
  }, 30_000);
});
