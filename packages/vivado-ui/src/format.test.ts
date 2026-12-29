import { describe, expect, test } from "bun:test";
import {
  DASH,
  formatAgo,
  formatBytes,
  formatCount,
  formatDuration,
  formatRatio,
  formatSlack,
  matchesQuery,
  shortCommit,
  withParams,
} from "./format";
import { at, DAY, HOUR, MINUTE, SECOND, START } from "./job.test-util";

const BROKEN = /NaN|Infinity|undefined|null/;
const MINUS = /[-−]/;

describe("formatDuration", () => {
  test("nothing measured is a dash", () => {
    expect(formatDuration(null)).toBe(DASH);
  });

  test.each([
    [0, /^0\s*s/],
    [45 * SECOND, /^45\s*s/],
    [90 * SECOND, /^1\s*m.*30/],
    [90 * MINUTE, /^1\s*h.*30/],
    [26 * HOUR, /^(26\s*h|1\s*d.*2)/],
  ])("%d ms", (ms, expected) => {
    expect(formatDuration(ms)).toMatch(expected);
  });

  test.each([1, 499, 999, 59_500, 59_999, HOUR - 1, HOUR, DAY - 1, 40 * DAY])(
    "%d ms never shows sixty of a unit",
    (ms) => {
      const text = formatDuration(ms);
      expect(text).not.toBe("");
      expect(text).not.toMatch(/\b60\s*(s|m)/);
      expect(text).not.toMatch(BROKEN);
    },
  );

  test("a clock that runs behind does not give a negative duration", () => {
    for (const ms of [-1, -SECOND, -HOUR]) {
      const text = formatDuration(ms);
      expect(text).not.toBe("");
      expect(text).not.toMatch(MINUS);
      expect(text).not.toMatch(BROKEN);
    }
  });
});

describe("formatBytes", () => {
  test.each([
    [0, /^0\s*B$/],
    [1, /^1\s*B$/],
    [999, /^999\s*B$/],
    [1_536, /^1\.5\s*[Kk]i?B$/],
    [5 * 1024 ** 3, /^5(\.\d+)?\s*Gi?B$/],
  ])("%d", (bytes, expected) => {
    expect(formatBytes(bytes)).toMatch(expected);
  });

  test.each([
    1_023,
    1_024,
    1024 ** 2 - 1,
    1024 ** 3 - 1,
    1024 ** 5,
    -1,
    -4_096,
  ])("%d is a finite number with a unit", (bytes) => {
    expect(formatBytes(bytes)).toMatch(/\d.*B$/);
    expect(formatBytes(bytes)).not.toMatch(BROKEN);
  });
});

describe("formatSlack", () => {
  test.each([
    [0.214, "+0.214"],
    [-1.032, "−1.032"],
    [12.5, "+12.500"],
    [-0.0006, "−0.001"],
    [null, DASH],
  ])("%p is %p", (ns, expected) => {
    expect(formatSlack(ns)).toBe(expected);
  });

  test("zero slack is met, so it is not negative", () => {
    expect(formatSlack(0)).toMatch(/^\+?0\.000$/);
    expect(formatSlack(-0)).toMatch(/^\+?0\.000$/);
  });
});

describe("formatRatio", () => {
  test.each([
    [0, /^0(\.0+)?\s*%$/],
    [0.5, /^50(\.0+)?\s*%$/],
    [1, /^100(\.0+)?\s*%$/],
    [1.2, /^120(\.0+)?\s*%$/],
  ])("%d", (ratio, expected) => {
    expect(formatRatio(ratio)).toMatch(expected);
  });

  test("no ratio is a dash", () => {
    expect(formatRatio(null)).toBe(DASH);
  });
});

describe("formatCount", () => {
  test("keeps every digit", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(63_400).replaceAll(/\D/g, "")).toBe("63400");
    expect(formatCount(1_234_567).replaceAll(/\D/g, "")).toBe("1234567");
  });

  test("half a block RAM is not rounded away", () => {
    expect(formatCount(12.5)).toMatch(/^12[.,]5$/);
  });
});

describe("formatAgo", () => {
  test.each([
    [5 * MINUTE, /5\s*m/],
    [3 * HOUR, /3\s*h/],
    [2 * DAY, /2\s*d/],
  ])("%d ms ago", (ms, expected) => {
    expect(formatAgo(at(-ms), START)).toMatch(expected);
  });

  test.each([0, -SECOND, -5 * MINUTE])(
    "a time %d ms ago is not negative",
    (ms) => {
      const text = formatAgo(at(-ms), START);
      expect(text).not.toBe("");
      expect(text).not.toMatch(MINUS);
      expect(text).not.toMatch(BROKEN);
    },
  );
});

describe("shortCommit", () => {
  test("is the start of the commit", () => {
    const commit = "a61da8ee0123456789abcdef0123456789abcdef";
    const short = shortCommit(commit) ?? "";
    expect(commit.startsWith(short)).toBe(true);
    expect(short.length).toBeGreaterThanOrEqual(7);
    expect(short.length).toBeLessThanOrEqual(12);
  });

  test("no commit is none", () => {
    expect(shortCommit(null)).toBeNull();
    expect(shortCommit(undefined)).toBeNull();
  });
});

describe("matchesQuery", () => {
  const fields = ["try explore", "blinky", null, undefined, "impl top"];

  test.each(["", "  ", "blinky", "explore blinky", "  top\ttry ", "blin"])(
    "%p matches",
    (query) => {
      expect(matchesQuery(query, fields)).toBe(true);
    },
  );

  test.each(["synth", "blinky synth", "null", "undefined"])(
    "%p does not",
    (query) => {
      expect(matchesQuery(query, fields)).toBe(false);
    },
  );

  test("without fields only the empty query matches", () => {
    expect(matchesQuery("", [])).toBe(true);
    expect(matchesQuery("a", [])).toBe(false);
  });
});

describe("withParams", () => {
  const read = (href: string) => {
    const url = new URL(href, "http://host");
    return [url.pathname, Object.fromEntries(url.searchParams)];
  };

  test("adds what is set and leaves out what is not", () => {
    expect(
      read(withParams("/vivado", { q: "a&b c", tab: null, flow: undefined })),
    ).toEqual(["/vivado", { q: "a&b c" }]);
  });

  test("nothing set leaves the address alone", () => {
    expect(withParams("/vivado", {})).toBe("/vivado");
    expect(withParams("/vivado", { q: null })).toBe("/vivado");
  });

  test("keeps the query that is already there", () => {
    expect(read(withParams("/admin?section=vivado", { tab: "log" }))).toEqual([
      "/admin",
      { section: "vivado", tab: "log" },
    ]);
  });
});
