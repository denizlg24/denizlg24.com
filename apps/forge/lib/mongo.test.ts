import { describe, expect, it } from "bun:test";

import { type JsonObjectParse, mongoFields, parseMongoJson } from "./mongo";

function expectError(result: JsonObjectParse): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.length).toBeGreaterThan(0);
}

describe("parseMongoJson", () => {
  it.each(["", " ", "\n\t  \n"])(
    "reads blank input %j as an empty object",
    (text) => {
      expect(parseMongoJson(text)).toEqual({ ok: true, value: {} });
    },
  );

  it("reads a JSON object as its value", () => {
    expect(parseMongoJson('{"age":{"$gt":30},"name":"deniz"}')).toEqual({
      ok: true,
      value: { age: { $gt: 30 }, name: "deniz" },
    });
  });

  it("reads an object surrounded by whitespace", () => {
    expect(parseMongoJson('  \n{ "createdAt": -1 }\n ')).toEqual({
      ok: true,
      value: { createdAt: -1 },
    });
  });

  it("reads an empty object", () => {
    expect(parseMongoJson("{}")).toEqual({ ok: true, value: {} });
  });

  it.each(["[]", '[{"a":1}]', "null", "42", '"text"', "true"])(
    "refuses the JSON non-object %s",
    (text) => {
      expectError(parseMongoJson(text));
    },
  );

  it.each(["{a:1}", "{", '{"a":1,}', "{'a':1}", "not json"])(
    "refuses the invalid JSON %s with a message",
    (text) => {
      expectError(parseMongoJson(text));
    },
  );
});

describe("mongoFields", () => {
  it("lists top-level keys, most frequent first", () => {
    expect(
      mongoFields([
        { a: 1, b: 2 },
        { a: 1, c: 3 },
        { a: 1, b: 2, d: 4 },
        { b: 1 },
      ]),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("orders keys seen equally often alphabetically", () => {
    expect(mongoFields([{ zeta: 1, alpha: 2 }, { mid: 3 }])).toEqual([
      "alpha",
      "mid",
      "zeta",
    ]);
  });

  it("puts a more frequent key ahead of an alphabetically earlier one", () => {
    expect(mongoFields([{ z: 1 }, { z: 1, a: 1 }])).toEqual(["z", "a"]);
  });

  it("lists only top-level keys", () => {
    expect(mongoFields([{ profile: { name: "x", age: 1 } }])).toEqual([
      "profile",
    ]);
  });

  it("counts a key once per document", () => {
    expect(
      mongoFields([{ b: 1 }, { b: 2 }, { a: 1 }, { a: 2 }, { a: 3 }]),
    ).toEqual(["a", "b"]);
  });

  it("is empty for no documents or empty documents", () => {
    expect(mongoFields([])).toEqual([]);
    expect(mongoFields([{}, {}])).toEqual([]);
  });

  it("caps the list at twenty by default", () => {
    const document: Record<string, unknown> = {};
    for (let index = 0; index < 25; index += 1) {
      document[`f${String(index).padStart(2, "0")}`] = index;
    }
    const fields = mongoFields([document]);
    expect(fields).toHaveLength(20);
    expect(fields[0]).toBe("f00");
    expect(fields[19]).toBe("f19");
  });

  it("caps the list at the given limit, keeping the most frequent", () => {
    expect(
      mongoFields([{ a: 1, b: 1, c: 1 }, { b: 1, c: 1 }, { c: 1 }], 2),
    ).toEqual(["c", "b"]);
  });
});
