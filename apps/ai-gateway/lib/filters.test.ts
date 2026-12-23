import { describe, expect, test } from "bun:test";
import {
  type Cursor,
  DEFAULT_TRACE_RANGE,
  DEFAULT_TRACE_SORT,
  decodeCursor,
  encodeCursor,
  exportSort,
  filterQuery,
  filterWindow,
  parseTraceFilter,
  parseTraceSort,
  TRACE_SORTS,
  toParams,
} from "./filters";
import { RANGE_MS, RANGES } from "./range";

const ID = "0199c0de-1234-7abc-8def-0123456789ab";
const NOW = 1_800_000_000_000;
const filter = (query: string) => parseTraceFilter(new URLSearchParams(query));
const sort = (query: string) => parseTraceSort(new URLSearchParams(query));
const exported = (query: string) => exportSort(new URLSearchParams(query));

describe("a cursor", () => {
  test.each<Cursor>([
    { value: "2026-12-23T00:00:00.000000Z", id: ID },
    { value: "2026-12-23T10:11:12.123456Z", id: ID },
    { value: "0.30000000000000004", id: ID },
    { value: "0", id: ID },
    { value: "-12", id: ID },
    { value: null, id: ID },
  ])("comes back as it was: %p", (cursor) => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  test("survives the query string", () => {
    const cursor = { value: "2026-12-23T10:11:12.123456Z", id: ID };
    const params = new URLSearchParams({ after: encodeCursor(cursor) });
    const read = new URLSearchParams(params.toString()).get("after");
    expect(decodeCursor(read)).toEqual(cursor);
  });

  test("tells an empty value from a zero", () => {
    expect(encodeCursor({ value: null, id: ID })).not.toBe(
      encodeCursor({ value: "0", id: ID }),
    );
  });

  test("is null when absent or malformed", () => {
    const wrongShapes = ["{}", "[]", "null", "1", '"x"', "[1,2]", '{"id":1}'];
    const malformed = [
      null,
      "",
      " ",
      "garbage",
      "%%%",
      "====",
      "\u0000",
      "é",
      "{",
      "undefined",
      ...wrongShapes,
      ...wrongShapes.map((text) => Buffer.from(text).toString("base64url")),
    ];
    for (const raw of malformed) expect(decodeCursor(raw)).toBeNull();
  });

  test("never throws however it is cut short", () => {
    const whole = encodeCursor({ value: "12.5", id: ID });
    for (let end = 0; end < whole.length; end += 1) {
      expect(() => decodeCursor(whole.slice(0, end))).not.toThrow();
    }
  });
});

describe("the trace sort", () => {
  test("reads every column both ways", () => {
    for (const key of TRACE_SORTS) {
      expect(sort(`sort=${key}`)).toEqual({ key, desc: false });
      expect(sort(`sort=-${key}`)).toEqual({ key, desc: true });
    }
  });

  test("falls back to the default when absent or unknown", () => {
    for (const query of ["", "sort=", "sort=bogus", "sort=-", "sort=--cost"]) {
      expect(sort(query)).toEqual(DEFAULT_TRACE_SORT);
    }
  });
});

describe("the export's sort", () => {
  test("keeps the direction of a list sorted by start time", () => {
    expect(exported("sort=started")).toEqual({ key: "started", desc: false });
    expect(exported("sort=-started")).toEqual({ key: "started", desc: true });
  });

  test("is newest first for every other column, whichever way", () => {
    for (const key of TRACE_SORTS.filter((key) => key !== "started")) {
      for (const sign of ["", "-"]) {
        expect(exported(`sort=${sign}${key}`)).toEqual({
          key: "started",
          desc: true,
        });
      }
    }
  });

  test("is newest first without a usable sort", () => {
    for (const query of ["", "sort=bogus"]) {
      expect(exported(query)).toEqual({ key: "started", desc: true });
    }
  });
});

describe("the trace filter", () => {
  test("is empty without params", () => {
    expect(filter("")).toEqual({
      q: "",
      keys: [],
      models: [],
      statuses: [],
      endpoints: [],
      sources: [],
      tags: [],
      errors: [],
      tools: [],
      session: "",
      user: "",
      prompt: "",
      promptVersion: null,
      run: "",
      range: DEFAULT_TRACE_RANGE,
      from: null,
      to: null,
    });
  });

  test("reads repeated facets as lists", () => {
    const read = filter(
      `key=${ID}&key=old+laptop&model=qwen&status=ok&status=error&endpoint=chat.completions&source=eval&tag=a&tag=b&error=overloaded&tool=search`,
    );
    expect(read).toMatchObject({
      keys: [ID, "old laptop"],
      models: ["qwen"],
      statuses: ["ok", "error"],
      endpoints: ["chat.completions"],
      sources: ["eval"],
      tags: ["a", "b"],
      errors: ["overloaded"],
      tools: ["search"],
    });
  });

  test("drops values no enum knows", () => {
    expect(
      filter("status=bogus&status=ok&endpoint=nope&source=toString&range=9y"),
    ).toMatchObject({
      statuses: ["ok"],
      endpoints: [],
      sources: [],
      range: DEFAULT_TRACE_RANGE,
    });
  });

  test("reads a prompt's version, and none from a malformed one", () => {
    expect(filter(`prompt=${ID}&version=4`)).toMatchObject({
      prompt: ID,
      promptVersion: 4,
    });
    for (const version of ["", "x", "1.5", "NaN", "-1"]) {
      expect(
        filter(`prompt=${ID}&version=${version}`).promptVersion,
      ).toBeNull();
    }
  });

  test("has no version 0, as versions start at 1", () => {
    expect(filter(`prompt=${ID}&version=0`).promptVersion).toBeNull();
  });

  test("ignores a window that is not two numbers", () => {
    for (const query of ["from=x&to=y", "from=&to=", "from=NaN&to=Infinity"]) {
      expect(filter(query)).toMatchObject({ from: null, to: null });
    }
  });
});

describe("the filter's window", () => {
  test("is the range up to now", () => {
    for (const range of RANGES) {
      expect(filterWindow(filter(`range=${range}`), NOW)).toEqual({
        from: NOW - RANGE_MS[range],
        to: NOW,
      });
    }
  });

  test("is the brushed one when there is one, over the range", () => {
    const from = NOW - 5000;
    const to = NOW - 1000;
    expect(
      filterWindow(filter(`range=30d&from=${from}&to=${to}`), NOW),
    ).toEqual({ from, to });
  });
});

describe("the filter part of a query string", () => {
  test("filters the same and leaves the page behind", () => {
    const query = `q=a+%26+b&key=${ID}&key=k2&status=ok&tag=x%2Cy&prompt=${ID}&version=2&range=7d&from=1000&to=2000`;
    const carried = new URLSearchParams(
      filterQuery(new URLSearchParams(`${query}&after=abc&before=def`)),
    );
    expect(parseTraceFilter(carried)).toEqual(filter(query));
    expect(carried.has("after")).toBe(false);
    expect(carried.has("before")).toBe(false);
  });
});

describe("params from a page's record", () => {
  test("repeats lists and skips what is undefined", () => {
    const params = toParams({ q: "a b", key: ["1", "2"], model: undefined });
    expect(params.getAll("q")).toEqual(["a b"]);
    expect(params.getAll("key")).toEqual(["1", "2"]);
    expect(params.has("model")).toBe(false);
  });
});
