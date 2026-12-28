import { describe, expect, test } from "bun:test";
import type { ProjectFile } from "@/lib/project/doc";
import { treeRows } from "@/lib/project/tree";

const file = (path: string): ProjectFile => ({
  id: `id of ${path}`,
  path,
  kind: "asset",
  asset: { sha: "ef".repeat(32), size: 1 },
});

function tree(paths: string[], folders: string[], closed: string[] = []) {
  return treeRows(paths.map(file), folders, new Set(closed)).map((row) =>
    row.kind === "folder"
      ? `${row.depth} ${row.open ? "open" : "closed"} ${row.path}`
      : `${row.depth} file ${row.file.path}`,
  );
}

describe("treeRows", () => {
  test("an empty project has no rows", () => {
    expect(treeRows([], [], new Set())).toEqual([]);
  });

  test("rows carry the folder's state and the file itself", () => {
    const plot = file("figures/plot.png");
    expect(treeRows([plot], ["figures"], new Set())).toEqual([
      { kind: "folder", path: "figures", depth: 0, open: true },
      { kind: "file", file: plot, depth: 1 },
    ]);
  });

  test("files are alphabetical whatever order they come in", () => {
    expect(tree(["c.tex", "a.tex", "b.tex"], [])).toEqual([
      "0 file a.tex",
      "0 file b.tex",
      "0 file c.tex",
    ]);
  });

  test("folders come before files at every level, contents right after", () => {
    expect(
      tree(
        ["a.tex", "z/b.tex", "z/y/c.tex", "m/d.tex"],
        ["z/y", "z", "m", "z/x"],
      ),
    ).toEqual([
      "0 open m",
      "1 file m/d.tex",
      "0 open z",
      "1 open z/x",
      "1 open z/y",
      "2 file z/y/c.tex",
      "1 file z/b.tex",
      "0 file a.tex",
    ]);
  });

  test("an empty folder is an open row with nothing beneath", () => {
    expect(tree(["a.tex"], ["empty"])).toEqual([
      "0 open empty",
      "0 file a.tex",
    ]);
  });

  test("a folder whose name extends another's does not split its contents", () => {
    expect(
      tree(
        ["fig/x.tex", "fig-old/y.tex", "fig/sub/z.tex"],
        ["fig-old", "fig", "fig/sub"],
      ),
    ).toEqual([
      "0 open fig",
      "1 open fig/sub",
      "2 file fig/sub/z.tex",
      "1 file fig/x.tex",
      "0 open fig-old",
      "1 file fig-old/y.tex",
    ]);
  });

  test("a closed folder hides everything beneath it at any depth", () => {
    expect(
      tree(
        ["a/x.tex", "a/b/y.tex", "a/b/c/z.tex", "main.tex"],
        ["a", "a/b", "a/b/c"],
        ["a"],
      ),
    ).toEqual(["0 closed a", "0 file main.tex"]);
  });

  test("a closed folder does not hide one with a similar name", () => {
    expect(
      tree(["fig/x.tex", "figures/y.tex"], ["fig", "figures"], ["fig"]),
    ).toEqual(["0 closed fig", "0 open figures", "1 file figures/y.tex"]);
  });

  test("a closed folder inside an open one hides only its own contents", () => {
    expect(
      tree(["a/x.tex", "a/b/y.tex", "a/c/z.tex"], ["a", "a/b", "a/c"], ["a/b"]),
    ).toEqual([
      "0 open a",
      "1 closed a/b",
      "1 open a/c",
      "2 file a/c/z.tex",
      "1 file a/x.tex",
    ]);
  });

  test("a folder closed inside a closed one has no row", () => {
    expect(tree(["a/b/y.tex"], ["a", "a/b"], ["a", "a/b"])).toEqual([
      "0 closed a",
    ]);
  });
});
