import { describe, expect, test } from "bun:test";

import type { AnsiSegment, AnsiStyle } from "./ansi";
import {
  findMatches,
  type LogMatch,
  MATCH_CAP,
  type MarkedSegment,
  markSegments,
  nearestMatch,
  stepMatch,
} from "./log-search";

describe("findMatches", () => {
  test("finds every case-insensitive occurrence in reading order", () => {
    expect(findMatches(["Hello hello", "nothing", "HELLO"], "hello")).toEqual([
      { row: 0, start: 0, end: 5 },
      { row: 0, start: 6, end: 11 },
      { row: 2, start: 0, end: 5 },
    ]);
  });

  test("an upper-case query finds lower-case text", () => {
    expect(findMatches(["timeout after 30s"], "TIMEOUT")).toEqual([
      { row: 0, start: 0, end: 7 },
    ]);
  });

  test("occurrences do not overlap", () => {
    expect(findMatches(["aaaa"], "aa")).toEqual([
      { row: 0, start: 0, end: 2 },
      { row: 0, start: 2, end: 4 },
    ]);
    expect(findMatches(["aaa"], "aa")).toEqual([{ row: 0, start: 0, end: 2 }]);
  });

  test("leading and trailing whitespace in the query is ignored", () => {
    expect(findMatches(["a error b"], "  error \t")).toEqual([
      { row: 0, start: 2, end: 7 },
    ]);
  });

  test("inner whitespace in the query is kept", () => {
    expect(findMatches(["not found", "notfound"], " not found ")).toEqual([
      { row: 0, start: 0, end: 9 },
    ]);
  });

  test.each(["", "   ", "\t"])("the empty query %p finds nothing", (query) => {
    expect(findMatches(["anything", ""], query)).toEqual([]);
  });

  test("no texts finds nothing", () => {
    expect(findMatches([], "x")).toEqual([]);
  });

  test("the query is literal text, not a pattern", () => {
    expect(findMatches(["axb a.b", "(x)[y]"], "a.b")).toEqual([
      { row: 0, start: 4, end: 7 },
    ]);
    expect(findMatches(["(x)[y]"], ")[")).toEqual([
      { row: 0, start: 2, end: 4 },
    ]);
    expect(findMatches(["a*b aab"], "a*")).toEqual([
      { row: 0, start: 0, end: 2 },
    ]);
  });

  test("an explicit cap keeps the first matches in reading order", () => {
    expect(findMatches(["x x", "x", "x x"], "x", 3)).toEqual([
      { row: 0, start: 0, end: 1 },
      { row: 0, start: 2, end: 3 },
      { row: 1, start: 0, end: 1 },
    ]);
  });

  test("MATCH_CAP is 10,000", () => {
    expect(MATCH_CAP).toBe(10_000);
  });

  test("the default cap is MATCH_CAP", () => {
    const texts = Array.from({ length: MATCH_CAP + 5 }, () => "hit");
    const matches = findMatches(texts, "hit");
    expect(matches).toHaveLength(MATCH_CAP);
    expect(matches.at(-1)).toEqual({ row: MATCH_CAP - 1, start: 0, end: 3 });
  });

  test("exactly MATCH_CAP occurrences are all found", () => {
    const texts = Array.from({ length: MATCH_CAP }, () => "hit");
    expect(findMatches(texts, "hit")).toHaveLength(MATCH_CAP);
  });

  test("every match covers text equal to the query, ignoring case", () => {
    const texts = ["Build FAILED", "failed: exit 1", "retry after failure"];
    for (const match of findMatches(texts, "fail")) {
      expect(
        (texts[match.row] ?? "").slice(match.start, match.end).toLowerCase(),
      ).toBe("fail");
    }
  });
});

describe("stepMatch", () => {
  test.each([1, -1] as const)("is -1 with no matches (delta %i)", (delta) => {
    expect(stepMatch(-1, 0, delta)).toBe(-1);
    expect(stepMatch(0, 0, delta)).toBe(-1);
  });

  test("from -1 forward goes to the first match", () => {
    expect(stepMatch(-1, 5, 1)).toBe(0);
  });

  test("from -1 back goes to the last match", () => {
    expect(stepMatch(-1, 5, -1)).toBe(4);
  });

  test("steps forward and back by one", () => {
    expect(stepMatch(2, 5, 1)).toBe(3);
    expect(stepMatch(2, 5, -1)).toBe(1);
  });

  test("wraps from the last to the first", () => {
    expect(stepMatch(4, 5, 1)).toBe(0);
  });

  test("wraps from the first to the last", () => {
    expect(stepMatch(0, 5, -1)).toBe(4);
  });

  test("a single match stays on itself", () => {
    expect(stepMatch(0, 1, 1)).toBe(0);
    expect(stepMatch(0, 1, -1)).toBe(0);
  });

  test("stepping forward count times returns to the start", () => {
    let current = 2;
    for (let i = 0; i < 7; i += 1) current = stepMatch(current, 7, 1);
    expect(current).toBe(2);
  });
});

describe("nearestMatch", () => {
  const matches: LogMatch[] = [
    { row: 2, start: 0, end: 1 },
    { row: 2, start: 4, end: 5 },
    { row: 5, start: 0, end: 1 },
    { row: 9, start: 3, end: 4 },
  ];

  test("is -1 with no matches", () => {
    expect(nearestMatch([], 0)).toBe(-1);
    expect(nearestMatch([], 10)).toBe(-1);
  });

  test("lands on the first match on the row itself", () => {
    expect(nearestMatch(matches, 2)).toBe(0);
    expect(nearestMatch(matches, 5)).toBe(2);
  });

  test("lands on the first match after the row", () => {
    expect(nearestMatch(matches, 3)).toBe(2);
    expect(nearestMatch(matches, 6)).toBe(3);
    expect(nearestMatch(matches, 0)).toBe(0);
  });

  test("falls back to the first match when none is at or after the row", () => {
    expect(nearestMatch(matches, 10)).toBe(0);
  });
});

const PLAIN: AnsiStyle = {
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
};
const RED: AnsiStyle = { ...PLAIN, fg: { kind: "palette", index: 1 } };
const BOLD: AnsiStyle = { ...PLAIN, bold: true };

function seg(text: string, style: AnsiStyle): AnsiSegment {
  return { ...style, text };
}

function marked(
  text: string,
  style: AnsiStyle,
  mark: MarkedSegment["mark"],
): MarkedSegment {
  return { ...style, text, mark };
}

describe("markSegments", () => {
  const segments = [seg("hello ", RED), seg("world", PLAIN)];

  test("with no ranges every run is unmarked and unchanged", () => {
    expect(markSegments(segments, [])).toEqual([
      marked("hello ", RED, "none"),
      marked("world", PLAIN, "none"),
    ]);
  });

  test("splits runs at a range that crosses a run boundary, keeping each style", () => {
    expect(
      markSegments(segments, [{ start: 3, end: 8, current: false }]),
    ).toEqual([
      marked("hel", RED, "none"),
      marked("lo ", RED, "match"),
      marked("wo", PLAIN, "match"),
      marked("rld", PLAIN, "none"),
    ]);
  });

  test("the focused range is marked current", () => {
    expect(
      markSegments(segments, [
        { start: 0, end: 2, current: false },
        { start: 7, end: 9, current: true },
      ]),
    ).toEqual([
      marked("he", RED, "match"),
      marked("llo ", RED, "none"),
      marked("w", PLAIN, "none"),
      marked("or", PLAIN, "current"),
      marked("ld", PLAIN, "none"),
    ]);
  });

  test("a range on a run boundary leaves no empty pieces", () => {
    expect(
      markSegments(
        [seg("ab", RED), seg("cd", PLAIN)],
        [{ start: 2, end: 4, current: true }],
      ),
    ).toEqual([marked("ab", RED, "none"), marked("cd", PLAIN, "current")]);
  });

  test("a range covering the whole line marks every run", () => {
    expect(
      markSegments(
        [seg("ab", RED), seg("cd", BOLD)],
        [{ start: 0, end: 4, current: false }],
      ),
    ).toEqual([marked("ab", RED, "match"), marked("cd", BOLD, "match")]);
  });

  test("two ranges inside one run split it into five pieces", () => {
    expect(
      markSegments(
        [seg("abcdefg", BOLD)],
        [
          { start: 1, end: 2, current: false },
          { start: 4, end: 6, current: true },
        ],
      ),
    ).toEqual([
      marked("a", BOLD, "none"),
      marked("b", BOLD, "match"),
      marked("cd", BOLD, "none"),
      marked("ef", BOLD, "current"),
      marked("g", BOLD, "none"),
    ]);
  });

  test("the concatenated text never changes", () => {
    const line = [
      seg("ERROR", RED),
      seg(" connect ", PLAIN),
      seg("refused", BOLD),
    ];
    const text = line.map((s) => s.text).join("");
    const rangeSets = [
      [],
      [{ start: 0, end: 21, current: true }],
      [
        { start: 0, end: 1, current: false },
        { start: 4, end: 7, current: true },
        { start: 13, end: 21, current: false },
      ],
      [{ start: 5, end: 14, current: false }],
    ];
    for (const ranges of rangeSets) {
      const out = markSegments(line, ranges);
      expect(out.map((s) => s.text).join("")).toBe(text);
    }
  });

  test("works on findMatches output for the same text", () => {
    const line = [seg("Retry ", PLAIN), seg("retry", RED)];
    const text = line.map((s) => s.text).join("");
    const ranges = findMatches([text], "retry").map((match, index) => ({
      start: match.start,
      end: match.end,
      current: index === 1,
    }));
    expect(markSegments(line, ranges)).toEqual([
      marked("Retry", PLAIN, "match"),
      marked(" ", PLAIN, "none"),
      marked("retry", RED, "current"),
    ]);
  });
});
