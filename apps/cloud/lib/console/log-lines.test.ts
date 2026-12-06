import { describe, expect, test } from "bun:test";

import { parseAnsi } from "./ansi";
import {
  clockTime,
  detectLevel,
  type LogLine,
  linesToText,
  splitTimestamp,
  toLogLine,
} from "./log-lines";
import { NOW } from "./test-fixtures";

const ESC = "\x1b";

describe("splitTimestamp Docker prefixes", () => {
  test("removes a nanosecond Docker timestamp and keeps it as epoch ms", () => {
    expect(
      splitTimestamp("2026-06-15T12:00:00.123456789Z GET /healthz 200"),
    ).toEqual({
      at: Date.parse("2026-06-15T12:00:00.123Z"),
      body: "GET /healthz 200",
    });
  });

  test("cuts nanoseconds to milliseconds without rounding up", () => {
    expect(splitTimestamp("2026-06-15T12:00:00.999999999Z x")).toEqual({
      at: Date.parse("2026-06-15T12:00:00.999Z"),
      body: "x",
    });
  });

  test("accepts a timestamp without a fraction", () => {
    expect(splitTimestamp("2026-06-15T12:00:00Z ready")).toEqual({
      at: Date.parse("2026-06-15T12:00:00.000Z"),
      body: "ready",
    });
  });

  test("accepts an RFC 3339 numeric offset", () => {
    expect(splitTimestamp("2026-06-15T14:00:00.250+02:00 ready")).toEqual({
      at: Date.parse("2026-06-15T12:00:00.250Z"),
      body: "ready",
    });
  });

  test("removes only the one separating space", () => {
    expect(splitTimestamp("2026-06-15T12:00:00.000000000Z   indented")).toEqual(
      {
        at: Date.parse("2026-06-15T12:00:00.000Z"),
        body: "  indented",
      },
    );
  });

  test("an empty line after the prefix gives an empty body", () => {
    expect(splitTimestamp("2026-06-15T12:00:00.000000000Z ")).toEqual({
      at: Date.parse("2026-06-15T12:00:00.000Z"),
      body: "",
    });
  });

  test("keeps escapes in the body", () => {
    expect(
      splitTimestamp(`2026-06-15T12:00:00.5Z ${ESC}[31mred${ESC}[0m`),
    ).toEqual({
      at: Date.parse("2026-06-15T12:00:00.500Z"),
      body: `${ESC}[31mred${ESC}[0m`,
    });
  });
});

describe("splitTimestamp agent prefixes", () => {
  test("an agent prefix sets the time and stays in the body", () => {
    const raw = "[agent 2026-06-15T12:00:01.250Z] cloning shortn-web";
    expect(splitTimestamp(raw)).toEqual({
      at: Date.parse("2026-06-15T12:00:01.250Z"),
      body: raw,
    });
  });
});

describe("splitTimestamp without a timestamp", () => {
  test.each([
    "plain output",
    "",
    "ready in 2026-06-15T12:00:00Z",
    "[agent] … 40 earlier lines dropped from the replay buffer",
    "[info 2026-06-15T12:00:00.000Z] not the agent",
  ])("%p has no time and an unchanged body", (raw) => {
    expect(splitTimestamp(raw)).toEqual({ at: null, body: raw });
  });
});

describe("detectLevel JSON fields", () => {
  test.each([
    ['{"level":"error","msg":"boom"}', "error"],
    ['{"level":"fatal","msg":"boom"}', "error"],
    ['{"level":"warn","msg":"slow"}', "warn"],
    ['{"level":"warning","msg":"slow"}', "warn"],
    ['{"level":"info","msg":"up"}', "info"],
    ['{"level":"debug","msg":"x"}', "debug"],
    ['{"level":"trace","msg":"x"}', "debug"],
    ['{"severity":"ERROR","message":"boom"}', "error"],
    ['{"severity":"WARNING","message":"slow"}', "warn"],
    ['{"lvl":"info","msg":"up"}', "info"],
  ] as const)("%s is %s", (text, level) => {
    expect(detectLevel(text)).toBe(level);
  });

  test.each([
    [60, "error"],
    [50, "error"],
    [40, "warn"],
    [30, "info"],
    [20, "debug"],
    [10, "debug"],
  ] as const)("pino level %i is %s", (n, level) => {
    expect(detectLevel(`{"level":${n},"time":1718452800000,"msg":"x"}`)).toBe(
      level,
    );
  });

  test("the JSON field wins over a level word in the message", () => {
    expect(detectLevel('{"level":"info","msg":"ERROR count reset"}')).toBe(
      "info",
    );
    expect(detectLevel('{"level":30,"msg":"WARN threshold changed"}')).toBe(
      "info",
    );
  });
});

describe("detectLevel words", () => {
  test.each([
    ["ERROR failed to bind :3000", "error"],
    ["[ERR] connection refused", "error"],
    ["FATAL out of memory", "error"],
    ["CRITICAL disk full", "error"],
    ["PANIC: runtime error", "error"],
    ["Error: connect ECONNREFUSED 127.0.0.1:5432", "error"],
    ["WARN slow query 812ms", "warn"],
    ["WARNING deprecated option", "warn"],
    ["INFO server started", "info"],
    ["DEBUG cache miss", "debug"],
    ["TRACE enter handler", "debug"],
    ["2026/06/15 12:00:00 [WARN] retrying", "warn"],
  ] as const)("%p is %s", (text, level) => {
    expect(detectLevel(text)).toBe(level);
  });

  test.each([
    "no errors found",
    "error count: 0",
    "warning: this is lower-case prose",
    "info about the request",
    "debugging session closed",
    "GET /healthz 200 3ms",
    "",
  ])("%p names no level", (text) => {
    expect(detectLevel(text)).toBeNull();
  });
});

describe("toLogLine", () => {
  const received = NOW + 5000;

  test("a Docker-stamped line takes its time from the stamp", () => {
    const raw = `2026-06-15T12:00:00.123456789Z ${ESC}[31mERROR${ESC}[0m bind failed`;
    const expected: LogLine = {
      number: 7,
      raw,
      body: `${ESC}[31mERROR${ESC}[0m bind failed`,
      text: "ERROR bind failed",
      segments: parseAnsi(`${ESC}[31mERROR${ESC}[0m bind failed`),
      at: Date.parse("2026-06-15T12:00:00.123Z"),
      stamped: true,
      level: "error",
    };
    expect(toLogLine(raw, 7, received)).toEqual(expected);
  });

  test("an unstamped line takes the time it arrived", () => {
    const expected: LogLine = {
      number: 1,
      raw: "INFO ready",
      body: "INFO ready",
      text: "INFO ready",
      segments: parseAnsi("INFO ready"),
      at: received,
      stamped: false,
      level: "info",
    };
    expect(toLogLine("INFO ready", 1, received)).toEqual(expected);
  });

  test("an agent line keeps its prefix in the body and is stamped", () => {
    const raw = "[agent 2026-06-15T11:59:00.000Z] health check ok";
    const line = toLogLine(raw, 3, received);
    expect(line.body).toBe(raw);
    expect(line.text).toBe(raw);
    expect(line.at).toBe(Date.parse("2026-06-15T11:59:00.000Z"));
    expect(line.stamped).toBe(true);
  });

  test("a line naming no level has a null level", () => {
    expect(toLogLine("listening on :3000", 2, received).level).toBeNull();
  });

  test("text has every escape removed", () => {
    const line = toLogLine(
      `${ESC}]0;title\x07${ESC}[1mbold${ESC}[0m${ESC}[K`,
      4,
      received,
    );
    expect(line.text).toBe("bold");
  });
});

describe("clockTime", () => {
  test("formats local time as HH:MM:SS.mmm", () => {
    const at = new Date(2026, 5, 15, 14, 3, 7, 412).getTime();
    expect(clockTime(at)).toBe("14:03:07.412");
  });

  test("pads every field", () => {
    const at = new Date(2026, 0, 2, 1, 2, 3, 4).getTime();
    expect(clockTime(at)).toBe("01:02:03.004");
  });

  test("midnight is 00:00:00.000", () => {
    const at = new Date(2026, 0, 2, 0, 0, 0, 0).getTime();
    expect(clockTime(at)).toBe("00:00:00.000");
  });
});

describe("linesToText", () => {
  const stamped = toLogLine(
    `2026-06-15T12:00:00.123Z ${ESC}[32mok${ESC}[0m`,
    1,
    NOW,
  );
  const unstamped = toLogLine(`${ESC}[1mplain${ESC}[0m`, 2, NOW + 1000);

  test("joins escape-free text one per line", () => {
    expect(linesToText([stamped, unstamped])).toBe("ok\nplain");
  });

  test("an empty list is an empty string", () => {
    expect(linesToText([])).toBe("");
    expect(linesToText([], true)).toBe("");
  });

  test("without withTime no line carries a time", () => {
    expect(linesToText([stamped], false)).toBe("ok");
  });

  test("with withTime a stamped line is prefixed with its ISO time", () => {
    const [first] = linesToText([stamped], true).split("\n");
    const iso = "2026-06-15T12:00:00.123Z";
    expect(first?.startsWith(iso)).toBe(true);
    expect(first?.endsWith("ok")).toBe(true);
    expect(first?.slice(iso.length, -"ok".length).trim()).toBe("");
    expect((first ?? "").length).toBeGreaterThan(iso.length + "ok".length);
  });

  test("with withTime an unstamped line is its text alone", () => {
    const lines = linesToText([stamped, unstamped], true).split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("plain");
  });
});
