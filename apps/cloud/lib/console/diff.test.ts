import { describe, expect, test } from "bun:test";

import {
  changedPaths,
  diffText,
  diffValues,
  shortPath,
  stableJson,
} from "./diff";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectKeysSortedEverywhere(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) expectKeysSortedEverywhere(item);
    return;
  }
  if (!isPlainObject(value)) return;
  const keys = Object.keys(value);
  expect(keys).toEqual([...keys].sort());
  for (const key of keys) expectKeysSortedEverywhere(value[key]);
}

describe("stableJson", () => {
  const nested = {
    zeta: 1,
    alpha: { delta: [{ y: 2, x: 1 }, 3], beta: "b" },
    mid: null,
  };
  const reordered = {
    mid: null,
    alpha: { beta: "b", delta: [{ x: 1, y: 2 }, 3] },
    zeta: 1,
  };

  test("is valid JSON of the same value", () => {
    expect(JSON.parse(stableJson(nested))).toEqual(nested);
  });

  test("sorts object keys at every depth, arrays included", () => {
    expectKeysSortedEverywhere(JSON.parse(stableJson(nested)));
  });

  test("key order never changes the text", () => {
    expect(stableJson(reordered)).toBe(stableJson(nested));
  });

  test("keeps array order", () => {
    expect(JSON.parse(stableJson([3, 1, 2]))).toEqual([3, 1, 2]);
    expect(stableJson([1, 2])).not.toBe(stableJson([2, 1]));
  });

  test("scalars are their JSON", () => {
    expect(stableJson("a")).toBe('"a"');
    expect(stableJson(5)).toBe("5");
    expect(stableJson(null)).toBe("null");
    expect(stableJson(true)).toBe("true");
  });
});

describe("diffValues", () => {
  test("an absent before is an add", () => {
    expect(diffValues(undefined, "x", "properties.a")).toEqual([
      { path: "properties.a", kind: "add", after: "x" },
    ]);
  });

  test("an absent after is a remove", () => {
    expect(diffValues("x", undefined, "properties.a")).toEqual([
      { path: "properties.a", kind: "remove", before: "x" },
    ]);
  });

  test("both absent is no change", () => {
    expect(diffValues(undefined, undefined, "properties.a")).toEqual([]);
  });

  test("different scalars are a change", () => {
    expect(diffValues(1, 2, "p")).toEqual([
      { path: "p", kind: "change", before: 1, after: 2 },
    ]);
  });

  test("null is a value, not absence", () => {
    expect(diffValues(null, 1, "p")).toEqual([
      { path: "p", kind: "change", before: null, after: 1 },
    ]);
  });

  test("equal scalars are no change", () => {
    expect(diffValues("a", "a", "p")).toEqual([]);
    expect(diffValues(0, 0, "p")).toEqual([]);
  });

  test("objects recurse into path.key, keys sorted", () => {
    const before = { b: 1, a: 2, c: { x: 1, z: true }, d: "same" };
    const after = { d: "same", c: { y: 3, x: 2 }, a: 3, b: 1 };
    expect(diffValues(before, after, "properties")).toEqual([
      { path: "properties.a", kind: "change", before: 2, after: 3 },
      { path: "properties.c.x", kind: "change", before: 1, after: 2 },
      { path: "properties.c.y", kind: "add", after: 3 },
      { path: "properties.c.z", kind: "remove", before: true },
    ]);
  });

  test("a key set to undefined counts as removed", () => {
    expect(diffValues({ a: 1 }, { a: undefined }, "p")).toEqual([
      { path: "p.a", kind: "remove", before: 1 },
    ]);
  });

  test("an object added whole is one add at its path", () => {
    expect(diffValues({}, { repo: { owner: "x" } }, "properties")).toEqual([
      { path: "properties.repo", kind: "add", after: { owner: "x" } },
    ]);
  });

  test("arrays compare whole", () => {
    expect(diffValues({ list: [1, 2] }, { list: [1, 3] }, "p")).toEqual([
      { path: "p.list", kind: "change", before: [1, 2], after: [1, 3] },
    ]);
  });

  test("equal arrays are no change", () => {
    expect(diffValues([1, { a: 1 }], [1, { a: 1 }], "p")).toEqual([]);
  });

  test("arrays of objects differing only in key order are no change", () => {
    expect(diffValues([{ a: 1, b: 2 }], [{ b: 2, a: 1 }], "p")).toEqual([]);
  });

  test("equal objects are no change", () => {
    expect(
      diffValues({ a: { b: [1] }, c: "x" }, { c: "x", a: { b: [1] } }, "p"),
    ).toEqual([]);
  });
});

describe("changedPaths", () => {
  test("lists the paths that differ in properties and tags", () => {
    const base = {
      properties: { healthPath: "/", repository: { productionBranch: "main" } },
      tags: { env: "prod" },
    };
    const latest = {
      properties: { healthPath: "/", repository: { productionBranch: "dev" } },
      tags: { env: "staging", team: "core" },
    };
    expect([...changedPaths(base, latest)].sort()).toEqual([
      "properties.repository.productionBranch",
      "tags.env",
      "tags.team",
    ]);
  });

  test("identical copies have no changed paths", () => {
    const copy = { properties: { a: 1 }, tags: { env: "prod" } };
    expect(
      changedPaths(copy, {
        properties: { a: 1 },
        tags: { env: "prod" },
      }),
    ).toEqual([]);
  });
});

describe("shortPath", () => {
  test("strips a leading properties.", () => {
    expect(shortPath("properties.values.NODE_ENV.value")).toBe(
      "values.NODE_ENV.value",
    );
    expect(shortPath("properties.healthPath")).toBe("healthPath");
  });

  test("leaves other paths alone", () => {
    expect(shortPath("tags.env")).toBe("tags.env");
    expect(shortPath("values.properties.x")).toBe("values.properties.x");
    expect(shortPath("propertiesX.a")).toBe("propertiesX.a");
  });
});

describe("diffText", () => {
  test("undefined is empty", () => {
    expect(diffText(undefined)).toBe("");
  });

  test("a string is returned as is", () => {
    expect(diffText("main")).toBe("main");
    expect(diffText("")).toBe("");
  });

  test("anything else is stable JSON", () => {
    expect(diffText(5)).toBe("5");
    expect(diffText(null)).toBe("null");
    expect(diffText(false)).toBe("false");
    const value = { b: [1, { d: 1, c: 2 }], a: "x" };
    expect(diffText(value)).toBe(stableJson(value));
    expect(diffText(value)).toBe(
      stableJson({ a: "x", b: [1, { c: 2, d: 1 }] }),
    );
  });
});
