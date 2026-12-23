import { describe, expect, test } from "bun:test";
import { type DiffLine, diffLines, hunks, stableJson } from "./diff";

const side = (lines: readonly DiffLine[], without: DiffLine["kind"]) =>
  lines.filter((line) => line.kind !== without).map((line) => line.text);

describe("a line diff", () => {
  test("marks a changed line between shared ones", () => {
    const lines = diffLines("a\nb\nc", "a\nx\nc");
    expect(lines).toHaveLength(4);
    expect(lines).toContainEqual({ kind: "same", text: "a", from: 1, to: 1 });
    expect(lines).toContainEqual({
      kind: "removed",
      text: "b",
      from: 2,
      to: null,
    });
    expect(lines).toContainEqual({
      kind: "added",
      text: "x",
      from: null,
      to: 2,
    });
    expect(lines).toContainEqual({ kind: "same", text: "c", from: 3, to: 3 });
  });

  test("rebuilds both texts and keeps the longest common part", () => {
    // LCS by hand: b c a (3), a c b (3), 2 of the repeated lines, none.
    for (const [before, after, common] of [
      ["a\nb\nc\na\nb", "b\nc\nx\na", 3],
      ["a\nc\nd\nb", "a\nx\nc\nb\ny", 3],
      ["a\na\na", "a\na", 2],
      ["a\nb", "c\nd", 0],
    ] as const) {
      const lines = diffLines(before, after);
      expect(side(lines, "added").join("\n")).toBe(before);
      expect(side(lines, "removed").join("\n")).toBe(after);
      expect(lines.filter((line) => line.kind === "same")).toHaveLength(common);
    }
  });

  test("is all the same for equal texts", () => {
    expect(
      diffLines("a\n\nb", "a\n\nb").every((line) => line.kind === "same"),
    ).toBe(true);
  });
});

describe("hunks", () => {
  const before = Array.from({ length: 30 }, (_, n) => `line ${n + 1}`);
  const after = before.map((line, n) => (n === 9 || n === 24 ? "new" : line));
  const lines = diffLines(before.join("\n"), after.join("\n"));

  test("keep every change with its context and a gap between", () => {
    const shown = hunks(lines, 1);
    const kept = shown.filter((line) => line !== null);
    expect(kept.filter((line) => line.kind !== "same")).toHaveLength(4);
    expect(
      kept.filter((line) => line.kind === "same").map((line) => line.from),
    ).toEqual([9, 11, 24, 26]);
    const between = shown.slice(
      shown.findIndex((line) => line?.from === 11),
      shown.findIndex((line) => line?.from === 24),
    );
    expect(between.filter((line) => line === null)).toHaveLength(1);
  });

  test("hold no line when nothing changed", () => {
    expect(hunks(diffLines("a\nb", "a\nb")).filter(Boolean)).toEqual([]);
  });
});

describe("stable JSON", () => {
  test("does not depend on key order, at any depth", () => {
    expect(stableJson({ a: 1, b: { c: [{ e: 1, d: 2 }], f: null } })).toBe(
      stableJson({ b: { f: null, c: [{ d: 2, e: 1 }] }, a: 1 }),
    );
  });

  test("keeps the order of a list and every value", () => {
    const value = { b: [3, 1, 2], a: "x" };
    expect(JSON.parse(stableJson(value))).toEqual(value);
    expect(stableJson({ a: [1, 2] })).not.toBe(stableJson({ a: [2, 1] }));
  });
});
