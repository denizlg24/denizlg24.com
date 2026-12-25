import { describe, expect, it } from "bun:test";
import {
  discoverWorkspaces,
  format,
  formatDev,
  readTree,
  type TerraformWorkspace,
} from "./terraform-select";

const discover = (fields: Record<string, unknown>, devFiles = true) =>
  discoverWorkspaces(
    new Map([
      ["apps/shop/infra/main.tf", ""],
      [
        "apps/shop/infra/workspace.json",
        JSON.stringify({ workspace: "shop", ...fields }),
      ],
      ...(devFiles
        ? [["apps/shop/infra/dev/main.tf", ""] satisfies [string, string]]
        : []),
    ]),
  );

const shop: TerraformWorkspace = {
  name: "shop",
  appDirectory: "apps/shop",
  directory: "apps/shop/infra",
  paths: [],
  migrates: null,
  dev: true,
};

const entries = (lines: string[], name: string): unknown => {
  const line = lines.find((candidate) => candidate.startsWith(`${name}=`));
  return JSON.parse(line?.slice(name.length + 1) ?? "null");
};

describe("a promotable workspace", () => {
  it("says so beside dev", () => {
    expect(discover({ dev: true, promotable: true })).toEqual([
      { ...shop, promotable: true },
    ]);
  });

  it("is not one that only has dev", () => {
    expect(discover({ dev: true })[0]?.promotable).toBeUndefined();
  });

  it("is an error without dev", () => {
    expect(() => discover({ promotable: true }, false)).toThrow();
    expect(() => discover({ promotable: true })).toThrow();
  });

  it.each([[false], [null], ["true"], [1], [{}], ["dev"]])(
    "is an error when promotable is %j",
    (promotable) => {
      expect(() => discover({ dev: true, promotable })).toThrow();
    },
  );

  it("is marked in the matrix, and only it", () => {
    const blog = { ...shop, name: "blog", directory: "apps/blog/infra" };
    const plain: TerraformWorkspace = {
      name: "plain",
      appDirectory: "apps/plain",
      directory: "apps/plain/infra",
      paths: [],
      migrates: null,
    };
    const lines = format({
      workspaces: [blog, plain, { ...shop, promotable: true }],
      reason: "changed",
    });
    expect(entries(lines, "matrix")).toEqual({
      include: [
        {
          workspace: "blog",
          directory: "apps/blog/infra",
          migrates: "",
          dev: true,
        },
        { workspace: "plain", directory: "apps/plain/infra", migrates: "" },
        {
          workspace: "shop",
          directory: "apps/shop/infra",
          migrates: "",
          dev: true,
          promotable: true,
        },
      ],
    });
  });

  it("does not turn up in the dev matrix unless it is selected", () => {
    expect(
      entries(formatDev({ workspaces: [], reason: "none" }), "dev_matrix"),
    ).toEqual({ include: [] });
  });
});

it("every workspace of this repository is valid", async () => {
  const workspaces = discoverWorkspaces(await readTree());
  expect(workspaces.length).toBeGreaterThan(0);
  for (const workspace of workspaces)
    if (workspace.promotable) expect(workspace.dev).toBe(true);
});
