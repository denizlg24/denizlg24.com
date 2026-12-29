import { describe, expect, test } from "bun:test";
import type { VivadoArtifact } from "@repo/schemas/cloud";
import {
  basename,
  byDirectory,
  dirname,
  groupArtifacts,
  isViewable,
  joinPath,
} from "./files";
import { at } from "./job.test-util";

const artifact = (
  path: string,
  kind: VivadoArtifact["kind"],
): VivadoArtifact => ({ path, kind, bytes: 10, modifiedAt: at(0) });

describe("paths", () => {
  test.each([
    ["rtl/core/alu.v", "rtl/core", "alu.v"],
    ["rtl/alu.v", "rtl", "alu.v"],
    ["alu.v", "", "alu.v"],
    ["rtl/.hidden", "rtl", ".hidden"],
  ])("%s is %p and %p, and back", (path, directory, name) => {
    expect(dirname(path)).toBe(directory);
    expect(basename(path)).toBe(name);
    expect(joinPath(directory, name)).toBe(path);
  });
});

describe("byDirectory", () => {
  test("the root first, then directories and files in path order", () => {
    const files = [
      "tb/top_tb.v",
      "rtl/b.v",
      "zz.tcl",
      "rtl/a.v",
      "rtl/core/alu.v",
      "README.md",
    ].map((path) => ({ path }));
    expect(byDirectory(files)).toEqual([
      { path: "", files: [{ path: "README.md" }, { path: "zz.tcl" }] },
      { path: "rtl", files: [{ path: "rtl/a.v" }, { path: "rtl/b.v" }] },
      { path: "rtl/core", files: [{ path: "rtl/core/alu.v" }] },
      { path: "tb", files: [{ path: "tb/top_tb.v" }] },
    ]);
  });

  test("the input keeps its order", () => {
    const files = [{ path: "b" }, { path: "a" }];
    byDirectory(files);
    expect(files).toEqual([{ path: "b" }, { path: "a" }]);
  });

  test("no files, no directories", () => {
    expect(byDirectory([])).toEqual([]);
  });
});

describe("groupArtifacts", () => {
  test("every artifact is in the one group of its kind", () => {
    const artifacts = [
      artifact("results/timing.rpt", "report"),
      artifact("results/top.bit", "bitstream"),
      artifact("results/power.rpt", "report"),
      artifact("vivado.log", "log"),
      artifact("results/notes.txt", "other"),
      artifact("results/route.dcp", "checkpoint"),
      artifact("results/wave.vcd", "waveform"),
    ];
    const groups = groupArtifacts(artifacts);
    expect(groups).toHaveLength(6);
    for (const group of groups) {
      expect(group.label).not.toBe("");
      expect(group.files.every((file) => file.kind === group.kind)).toBe(true);
    }
    expect(
      groups
        .flatMap((group) => group.files)
        .map((file) => file.path)
        .sort(),
    ).toEqual(artifacts.map((file) => file.path).sort());
  });

  test("a kind without files has no group", () => {
    expect(groupArtifacts([])).toEqual([]);
    expect(
      groupArtifacts([artifact("a.log", "log")]).map((group) => group.kind),
    ).toEqual(["log"]);
  });
});

describe("isViewable", () => {
  test.each([
    ["results/timing.rpt", "report", true],
    ["vivado.log", "log", true],
    ["results/top.bit", "bitstream", false],
    ["results/route.dcp", "checkpoint", false],
    ["results/wave.wdb", "waveform", false],
  ] as const)("%s", (path, kind, expected) => {
    expect(isViewable(artifact(path, kind))).toBe(expected);
  });
});
