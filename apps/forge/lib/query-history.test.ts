import { describe, expect, it } from "bun:test";

import {
  type HistoryEntry,
  parseHistory,
  pushHistory,
  removeEntry,
  toggleSaved,
} from "./query-history";

function unsaved(...queries: string[]): HistoryEntry[] {
  return queries.map((query) => ({ query, saved: false }));
}

function saved(query: string): HistoryEntry {
  return { query, saved: true };
}

describe("pushHistory", () => {
  it("adds a new query at the front", () => {
    expect(pushHistory(unsaved("a"), "b")).toEqual(unsaved("b", "a"));
    expect(pushHistory([], "up")).toEqual(unsaved("up"));
  });

  it("trims the query", () => {
    expect(pushHistory([], "  up  ")).toEqual(unsaved("up"));
  });

  it("moves an existing query to the front instead of repeating it", () => {
    expect(pushHistory(unsaved("a", "b", "c"), "b")).toEqual(
      unsaved("b", "a", "c"),
    );
  });

  it("compares after trimming", () => {
    expect(pushHistory(unsaved("up", "a"), " up ")).toEqual(unsaved("up", "a"));
  });

  it("ignores a blank query", () => {
    const entries = unsaved("a", "b");
    expect(pushHistory(entries, "   ")).toEqual(entries);
    expect(pushHistory(entries, "")).toEqual(entries);
  });

  it("keeps saved entries ahead of a newly pushed unsaved one", () => {
    expect(pushHistory([saved("x"), ...unsaved("a", "b")], "b")).toEqual([
      saved("x"),
      ...unsaved("b", "a"),
    ]);
  });

  it("keeps the saved flag of a re-pushed saved entry and moves it to the front of the saved ones", () => {
    expect(
      pushHistory([saved("s1"), saved("s2"), ...unsaved("a")], "s2"),
    ).toEqual([saved("s2"), saved("s1"), ...unsaved("a")]);
  });

  it("drops the oldest unsaved entries past the limit", () => {
    expect(pushHistory(unsaved("a", "b", "c"), "d", 3)).toEqual(
      unsaved("d", "a", "b"),
    );
  });

  it("never ages out saved entries", () => {
    expect(
      pushHistory(
        [saved("s1"), saved("s2"), ...unsaved("a", "b", "c")],
        "d",
        3,
      ),
    ).toEqual([saved("s1"), saved("s2"), ...unsaved("d", "a", "b")]);
  });

  it("caps unsaved entries at 20 by default", () => {
    let entries: HistoryEntry[] = [];
    for (let i = 0; i < 25; i++) entries = pushHistory(entries, `q${i}`);
    expect(entries).toHaveLength(20);
    expect(entries[0]?.query).toBe("q24");
    expect(entries.at(-1)?.query).toBe("q5");
  });
});

describe("toggleSaved", () => {
  it("saves an entry and moves it ahead of unsaved ones", () => {
    expect(toggleSaved(unsaved("a", "b", "c"), "b")).toEqual([
      saved("b"),
      ...unsaved("a", "c"),
    ]);
  });

  it("unsaves a saved entry and keeps saved entries first", () => {
    const result = toggleSaved(
      [saved("s1"), saved("s2"), ...unsaved("a")],
      "s1",
    );
    expect(result.find((e) => e.query === "s1")?.saved).toBe(false);
    expect(result[0]).toEqual(saved("s2"));
    expect(result.map((e) => e.query).sort()).toEqual(["a", "s1", "s2"]);
  });
});

describe("removeEntry", () => {
  it("drops the entry and keeps the rest in order", () => {
    expect(removeEntry([saved("s"), ...unsaved("a", "b")], "a")).toEqual([
      saved("s"),
      ...unsaved("b"),
    ]);
    expect(removeEntry([saved("s"), ...unsaved("a")], "s")).toEqual(
      unsaved("a"),
    );
  });
});

describe("parseHistory", () => {
  it("returns nothing for null, invalid JSON or a non-array", () => {
    expect(parseHistory(null)).toEqual([]);
    expect(parseHistory("not json")).toEqual([]);
    expect(parseHistory('{"query":"a"}')).toEqual([]);
    expect(parseHistory('"a"')).toEqual([]);
    expect(parseHistory("null")).toEqual([]);
  });

  it("accepts plain strings and entry objects", () => {
    expect(
      parseHistory(JSON.stringify(["a", { query: "b", saved: true }])),
    ).toEqual([
      { query: "a", saved: false },
      { query: "b", saved: true },
    ]);
  });

  it("skips malformed items", () => {
    expect(
      parseHistory(
        JSON.stringify([
          "a",
          5,
          null,
          { query: 3 },
          { x: 1 },
          [],
          { query: "b", saved: false },
        ]),
      ),
    ).toEqual([
      { query: "a", saved: false },
      { query: "b", saved: false },
    ]);
  });
});
