import { describe, expect, test } from "bun:test";

import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "./sort";

type Key = "name" | "modified" | "size";
const KEYS: readonly Key[] = ["name", "modified", "size"];
const FALLBACK: SortState<Key> = { key: "modified", desc: true };

describe("parseSort", () => {
  test("a bare key sorts ascending", () => {
    expect(parseSort("name", KEYS, FALLBACK)).toEqual({
      key: "name",
      desc: false,
    });
  });

  test("a leading - sorts descending", () => {
    expect(parseSort("-size", KEYS, FALLBACK)).toEqual({
      key: "size",
      desc: true,
    });
  });

  test.each(["bogus", "-bogus", "", "-", "Name"])(
    "%p falls back to the default",
    (raw) => {
      expect(parseSort(raw, KEYS, FALLBACK)).toEqual(FALLBACK);
    },
  );
});

describe("formatSort", () => {
  test("ascending is the bare key", () => {
    expect(formatSort<Key>({ key: "name", desc: false })).toBe("name");
  });

  test("descending prefixes -", () => {
    expect(formatSort<Key>({ key: "modified", desc: true })).toBe("-modified");
  });

  test("round-trips through parseSort", () => {
    for (const key of KEYS) {
      for (const desc of [false, true]) {
        const state: SortState<Key> = { key, desc };
        expect(parseSort(formatSort(state), KEYS, FALLBACK)).toEqual(state);
      }
    }
  });
});

describe("toggleSort", () => {
  test("clicking the sorted column flips it", () => {
    expect(toggleSort<Key>({ key: "name", desc: false }, "name")).toEqual({
      key: "name",
      desc: true,
    });
    expect(toggleSort<Key>({ key: "name", desc: true }, "name")).toEqual({
      key: "name",
      desc: false,
    });
  });

  test("flipping ignores the column's natural direction", () => {
    expect(
      toggleSort<Key>({ key: "modified", desc: true }, "modified", [
        "modified",
      ]),
    ).toEqual({
      key: "modified",
      desc: false,
    });
  });

  test("another column starts ascending by default", () => {
    expect(toggleSort<Key>({ key: "name", desc: true }, "size")).toEqual({
      key: "size",
      desc: false,
    });
  });

  test("another column listed as descending-first starts descending", () => {
    expect(
      toggleSort<Key>({ key: "name", desc: false }, "modified", [
        "modified",
        "size",
      ]),
    ).toEqual({
      key: "modified",
      desc: true,
    });
  });

  test("another column not listed as descending-first starts ascending", () => {
    expect(
      toggleSort<Key>({ key: "modified", desc: true }, "name", ["modified"]),
    ).toEqual({
      key: "name",
      desc: false,
    });
  });
});

interface Row {
  id: string;
  name: string | null;
  size: number | null;
}

function value(row: Row, key: Key): string | number | null {
  if (key === "name") return row.name;
  if (key === "size") return row.size;
  return null;
}

const rows: Row[] = [
  { id: "r1", name: "bravo", size: 30 },
  { id: "r2", name: null, size: 10 },
  { id: "r3", name: "alpha", size: null },
  { id: "r4", name: "charlie", size: 20 },
  { id: "r5", name: null, size: null },
];

describe("sortRows", () => {
  test("sorts strings ascending", () => {
    expect(
      sortRows(rows, { key: "name", desc: false }, value).map((r) => r.id),
    ).toEqual(["r3", "r1", "r4", "r2", "r5"]);
  });

  test("sorts strings descending with nulls still last", () => {
    expect(
      sortRows(rows, { key: "name", desc: true }, value).map((r) => r.id),
    ).toEqual(["r4", "r1", "r3", "r2", "r5"]);
  });

  test("sorts numbers ascending with nulls last", () => {
    expect(
      sortRows(rows, { key: "size", desc: false }, value).map((r) => r.id),
    ).toEqual(["r2", "r4", "r1", "r3", "r5"]);
  });

  test("sorts numbers descending with nulls last", () => {
    expect(
      sortRows(rows, { key: "size", desc: true }, value).map((r) => r.id),
    ).toEqual(["r1", "r4", "r2", "r3", "r5"]);
  });

  test("numbers compare numerically, not as text", () => {
    const numeric: Row[] = [
      { id: "a", name: null, size: 100 },
      { id: "b", name: null, size: 9 },
      { id: "c", name: null, size: 20 },
    ];
    expect(
      sortRows(numeric, { key: "size", desc: false }, value).map((r) => r.id),
    ).toEqual(["b", "c", "a"]);
  });

  test("ties keep input order ascending", () => {
    const tied: Row[] = [
      { id: "t1", name: "same", size: 1 },
      { id: "t2", name: "same", size: 2 },
      { id: "t3", name: "same", size: 3 },
    ];
    expect(
      sortRows(tied, { key: "name", desc: false }, value).map((r) => r.id),
    ).toEqual(["t1", "t2", "t3"]);
  });

  test("ties keep input order descending", () => {
    const tied: Row[] = [
      { id: "t1", name: "same", size: 1 },
      { id: "x", name: "zulu", size: 1 },
      { id: "t2", name: "same", size: 2 },
      { id: "t3", name: "same", size: 3 },
    ];
    expect(
      sortRows(tied, { key: "name", desc: true }, value).map((r) => r.id),
    ).toEqual(["x", "t1", "t2", "t3"]);
  });

  test("null ties keep input order", () => {
    expect(
      sortRows(rows, { key: "name", desc: false }, value)
        .filter((r) => r.name === null)
        .map((r) => r.id),
    ).toEqual(["r2", "r5"]);
    expect(
      sortRows(rows, { key: "name", desc: true }, value)
        .filter((r) => r.name === null)
        .map((r) => r.id),
    ).toEqual(["r2", "r5"]);
  });

  test("does not reorder the input array", () => {
    const input = [...rows];
    sortRows(input, { key: "name", desc: false }, value);
    expect(input.map((r) => r.id)).toEqual(rows.map((r) => r.id));
  });
});
