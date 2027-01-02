import { describe, expect, it } from "bun:test";
import type { HostFileEntry } from "@repo/schemas/cloud";

import { imageType, pathCrumbs, pathIssue, replacedNames } from "./job-files";

function entry(
  name: string,
  kind: HostFileEntry["kind"] = "file",
): HostFileEntry {
  return {
    name,
    kind,
    bytes: kind === "file" ? 10 : null,
    modifiedAt: "2027-01-02T10:00:00Z",
  };
}

describe("pathCrumbs", () => {
  it("has none at the workspace's root", () => {
    expect(pathCrumbs("")).toEqual([]);
  });

  it("names each directory with the path that leads to it", () => {
    expect(pathCrumbs("runs/2027/loss.csv").slice(0, 2)).toEqual([
      { name: "runs", path: "runs" },
      { name: "2027", path: "runs/2027" },
    ]);
  });

  it("tells directories of the same name apart", () => {
    expect(pathCrumbs("a/a/a/file").slice(0, 3)).toEqual([
      { name: "a", path: "a" },
      { name: "a", path: "a/a" },
      { name: "a", path: "a/a/a" },
    ]);
  });
});

describe("imageType", () => {
  it.each([
    ["plot.png", "image/png"],
    ["photo.jpg", "image/jpeg"],
    ["photo.jpeg", "image/jpeg"],
    ["loop.gif", "image/gif"],
    ["frame.webp", "image/webp"],
    ["graph.svg", "image/svg+xml"],
    ["PLOT.PNG", "image/png"],
    ["runs/v1.2/loss.curve.Png", "image/png"],
  ])("knows %s", (path, type) => {
    expect(imageType(path)).toBe(type);
  });

  it.each([
    "notes.txt",
    "Makefile",
    "plot.png.txt",
    "plots.png/data",
    "",
    "png",
  ])("is null for %j", (path) => {
    expect(imageType(path)).toBeNull();
  });
});

describe("pathIssue", () => {
  it.each(["a", "runs/2027/loss.csv", "a..b", ".hidden", "with space.txt"])(
    "has nothing against %s",
    (path) => {
      expect(pathIssue(path)).toBeNull();
    },
  );

  it.each(["", "/etc/passwd", "..", "a/../b", "a\nb", "x".repeat(1_001)])(
    "says what is wrong with %j",
    (path) => {
      expect(pathIssue(path)).toMatch(/\S/);
    },
  );
});

describe("replacedNames", () => {
  it("lists the uploaded names the directory already has", () => {
    expect(
      replacedNames(
        ["b.txt", "new.txt", "a.txt"],
        [entry("a.txt"), entry("b.txt"), entry("other.txt")],
      ).sort(),
    ).toEqual(["a.txt", "b.txt"]);
  });

  it("tells names apart by case", () => {
    expect(replacedNames(["A.txt"], [entry("a.txt")])).toEqual([]);
  });

  it("is empty for an empty directory or no upload", () => {
    expect(replacedNames(["a.txt"], [])).toEqual([]);
    expect(replacedNames([], [entry("a.txt")])).toEqual([]);
  });
});
