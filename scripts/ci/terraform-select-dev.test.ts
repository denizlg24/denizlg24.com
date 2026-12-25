import { describe, expect, it } from "bun:test";
import {
  discoverWorkspaces,
  format,
  formatDev,
  type TerraformWorkspace,
} from "./terraform-select";

type Files = Record<string, string>;

const discover = (files: Files) =>
  discoverWorkspaces(new Map(Object.entries(files)));

const infra = (
  fields: Record<string, unknown>,
  extra: Files = {},
  directory = "apps/shop/infra",
): Files => ({
  [`${directory}/main.tf`]: "",
  [`${directory}/workspace.json`]: JSON.stringify({
    workspace: "shop",
    ...fields,
  }),
  ...extra,
});

const DEV_TF = { "apps/shop/infra/dev/main.tf": "" };

const shop: TerraformWorkspace = {
  name: "shop",
  appDirectory: "apps/shop",
  directory: "apps/shop/infra",
  paths: [],
  migrates: null,
};
const blog: TerraformWorkspace = {
  name: "blog",
  appDirectory: "apps/blog",
  directory: "apps/blog/infra",
  paths: [],
  migrates: "blog-db",
  dev: true,
};

/** `name=value` lines, as `$GITHUB_OUTPUT` reads them. */
function outputs(lines: string[]): Record<string, string> {
  return Object.fromEntries(
    lines.map((line) => {
      expect(line).not.toContain("\n");
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }),
  );
}

describe("a workspace with a dev environment", () => {
  it("is one whose manifest says so and has a dev configuration", () => {
    expect(discover(infra({ dev: true }, DEV_TF))).toEqual([
      { ...shop, dev: true },
    ]);
  });

  it("is looked for in an infra-<suffix> directory too", () => {
    const directory = "apps/shop/infra-worker";
    expect(
      discover(
        infra({ dev: true }, { [`${directory}/dev/main.tf`]: "" }, directory),
      ),
    ).toEqual([{ ...shop, directory, dev: true }]);
  });

  it("is marked by nothing when the manifest does not mention dev", () => {
    expect(discover(infra({}))[0]?.dev).toBeUndefined();
  });

  const incomplete: [string, Files][] = [
    ["dev is on without a dev directory", infra({ dev: true })],
    [
      "the dev directory has no .tf",
      infra({ dev: true }, { "apps/shop/infra/dev/README.md": "" }),
    ],
    [
      "the only .tf is below the dev directory",
      infra({ dev: true }, { "apps/shop/infra/dev/modules/site/main.tf": "" }),
    ],
    [
      "the only dev configuration is another workspace's",
      {
        ...infra({ dev: true }),
        ...infra(
          { workspace: "shop-worker", dev: true },
          { "apps/shop/infra-worker/dev/main.tf": "" },
          "apps/shop/infra-worker",
        ),
      },
    ],
    ["there is a dev configuration without dev", infra({}, DEV_TF)],
  ];
  it.each(incomplete)("is an error when %s", (_, files) => {
    expect(() => discover(files)).toThrow();
  });

  it.each([[false], [null], ["true"], [1], [{}], [[]], ["dev"]])(
    "is an error when dev is %j",
    (dev) => {
      expect(() => discover(infra({ dev }))).toThrow();
      expect(() => discover(infra({ dev }, DEV_TF))).toThrow();
    },
  );
});

describe("the matrices", () => {
  it("mark only the workspaces with dev", () => {
    const { any, matrix = "" } = outputs(
      format({ workspaces: [blog, shop], reason: "changed" }),
    );
    expect(any).toBe("true");
    expect(JSON.parse(matrix)).toEqual({
      include: [
        {
          workspace: "blog",
          directory: "apps/blog/infra",
          migrates: "blog-db",
          dev: true,
        },
        { workspace: "shop", directory: "apps/shop/infra", migrates: "" },
      ],
    });
  });

  it("list only the workspaces with dev in the dev matrix", () => {
    const printed = outputs(
      formatDev({ workspaces: [shop, blog], reason: "changed" }),
    );
    expect(Object.keys(printed).sort()).toEqual(["any_dev", "dev_matrix"]);
    expect(printed.any_dev).toBe("true");
    expect(JSON.parse(printed.dev_matrix ?? "")).toMatchObject({
      include: [{ workspace: "blog", directory: "apps/blog/infra" }],
    });
  });

  it.each([
    ["no workspace has dev", [shop]],
    ["nothing is selected", []],
  ])("have an empty dev matrix when %s", (_, workspaces) => {
    expect(formatDev({ workspaces, reason: "nothing changed" }).sort()).toEqual(
      ["any_dev=false", 'dev_matrix={"include":[]}'],
    );
  });
});
