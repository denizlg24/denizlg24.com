import { describe, expect, test } from "bun:test";
import {
  appendLog,
  EMPTY_LOG,
  filterLines,
  LOG_LINE_LIMIT,
  type LogLevel,
  type LogState,
  lineSeverity,
  textLines,
  visibleLines,
} from "./log";

const read = (pages: string[], limit?: number): LogState =>
  pages.reduce(
    (state, data) => appendLog(state, { data, truncated: false }, limit),
    EMPTY_LOG,
  );
const texts = (lines: readonly { text: string }[]) =>
  lines.map((line) => line.text);

describe("lineSeverity", () => {
  test.each([
    ["ERROR: [Synth 8-439] module 'x' not found", "error"],
    ["CRITICAL WARNING: [Timing 38-282] not met", "critical"],
    ["WARNING: [Synth 8-7080] parallel synthesis", "warning"],
    ["INFO: [Common 17-206] Exiting Vivado", "info"],
    ["Error: assertion failed", "error"],
    ["Fatal: cannot go on", "error"],
    ["", null],
    ["synth_design completed successfully", null],
    ["0 Warnings, 0 Critical Warnings and 0 Errors encountered.", null],
    ["ERRORS found: 0", null],
  ] as const)("%p is %p", (line, expected) => {
    expect(lineSeverity(line)).toBe(expected);
  });
});

describe("appendLog", () => {
  test("splits lines and numbers them from the first read", () => {
    const state = read(["one\nERROR: [A 1-1] two\n"]);
    expect(state.lines).toEqual([
      { number: 1, text: "one", severity: null },
      { number: 2, text: "ERROR: [A 1-1] two", severity: "error" },
    ]);
    expect(state.partial).toBe("");
    expect(state.dropped).toBe(0);
    expect(state.truncated).toBe(false);
  });

  test("a line without its newline waits", () => {
    const state = read(["one\ntw"]);
    expect(texts(state.lines)).toEqual(["one"]);
    expect(state.partial).toBe("tw");
    expect(
      texts(appendLog(state, { data: "o\n", truncated: false }).lines),
    ).toEqual(["one", "two"]);
  });

  test("blank lines count", () => {
    expect(texts(read(["a\n\n\nb\n"]).lines)).toEqual(["a", "", "", "b"]);
  });

  test("where the pages are cut makes no difference", () => {
    const log =
      "INFO: [A 1-1] µs\n\nCRITICAL WARNING: [B 2-2] x\nplain\nERROR: [C 3-3] y\nend";
    const whole = read([log]);
    expect(texts(whole.lines)).toEqual(log.split("\n").slice(0, -1));
    for (let size = 1; size < log.length; size++) {
      const pages: string[] = [];
      for (let from = 0; from < log.length; from += size)
        pages.push(log.slice(from, from + size));
      const { width: _paged, ...paged } = read(pages);
      const { width: _whole, ...once } = whole;
      expect(paged).toEqual(once);
    }
  });

  test("an empty page changes no line", () => {
    const state = read(["one\ntw"]);
    const next = appendLog(state, { data: "", truncated: false });
    expect(next.lines).toEqual(state.lines);
    expect(next.partial).toBe("tw");
  });

  test("the state before is left as it was", () => {
    const state = read(["one\n"]);
    appendLog(state, { data: "two\n", truncated: false });
    expect(texts(state.lines)).toEqual(["one"]);
    expect(EMPTY_LOG.lines).toEqual([]);
    expect(EMPTY_LOG.partial).toBe("");
  });

  test("a log that began late stays marked", () => {
    const first = appendLog(EMPTY_LOG, { data: "x\n", truncated: true });
    expect(first.truncated).toBe(true);
    expect(appendLog(first, { data: "y\n", truncated: false }).truncated).toBe(
      true,
    );
  });

  test("exactly the limit is kept whole", () => {
    const state = read(["1\n2\n3\n"], 3);
    expect(texts(state.lines)).toEqual(["1", "2", "3"]);
    expect(state.dropped).toBe(0);
  });

  test("over the limit the front goes, and the numbers stay", () => {
    const state = read(["1\n2\n3\n4\n", "5\n"], 3);
    expect(state.lines.map((line) => [line.number, line.text])).toEqual([
      [3, "3"],
      [4, "4"],
      [5, "5"],
    ]);
    expect(state.dropped).toBe(2);
  });

  test("the limit is LOG_LINE_LIMIT", () => {
    const state = read(["x\n".repeat(LOG_LINE_LIMIT + 5)]);
    expect(state.lines).toHaveLength(LOG_LINE_LIMIT);
    expect(state.dropped).toBe(5);
  });

  test("the width is that of the longest line seen", () => {
    expect(EMPTY_LOG.width).toBe(0);
    expect(read(["abc\nabcdefgh\nab\n"]).width).toBe(8);
    expect(read(["abc\n", "abcdefgh\n", "ab\n"]).width).toBe(8);
  });

  test("the width does not shrink when the longest line is dropped", () => {
    expect(read(["abcdefgh\n", "a\n", "ab\n", "abc\n"], 3).width).toBe(8);
  });
});

describe("visibleLines", () => {
  test("ends with the line still being written", () => {
    const lines = visibleLines(read(["one\nERROR: [A 1-1] tw"]));
    expect(lines).toEqual([
      { number: 1, text: "one", severity: null },
      { number: 2, text: "ERROR: [A 1-1] tw", severity: "error" },
    ]);
  });

  test("numbers it after dropped lines too", () => {
    const lines = visibleLines(read(["1\n2\n3\n4\n5"], 2));
    expect(lines.map((line) => [line.number, line.text])).toEqual([
      [3, "3"],
      [4, "4"],
      [5, "5"],
    ]);
  });

  test("has nothing to add after a newline", () => {
    expect(texts(visibleLines(read(["one\n"])))).toEqual(["one"]);
    expect(visibleLines(EMPTY_LOG)).toEqual([]);
  });
});

describe("textLines", () => {
  test("a newline at the end starts no line", () => {
    expect(
      textLines("a\n\nb\n").map((line) => [line.number, line.text]),
    ).toEqual([
      [1, "a"],
      [2, ""],
      [3, "b"],
    ]);
    expect(texts(textLines("a\nb"))).toEqual(["a", "b"]);
  });
});

describe("filterLines", () => {
  const { lines } = read([
    "plain clk\n",
    "INFO: [A 1-1] clk\n",
    "WARNING: [B 1-1] clk\n",
    "CRITICAL WARNING: [C 1-1] rst\n",
    "ERROR: [D 1-1] clk\n",
  ]);
  const numbers = (query: string, level: LogLevel) =>
    filterLines(lines, { query, level }).map((line) => line.number);

  test.each([
    ["all", [1, 2, 3, 4, 5]],
    ["warning", [3, 4, 5]],
    ["critical", [4, 5]],
    ["error", [5]],
  ] as const)("%s is a floor", (level, expected) => {
    expect(numbers("", level)).toEqual([...expected]);
  });

  test("the query and the level both have to hold", () => {
    expect(numbers("clk", "all")).toEqual([1, 2, 3, 5]);
    expect(numbers("clk", "warning")).toEqual([3, 5]);
    expect(numbers("nothing", "all")).toEqual([]);
  });
});
