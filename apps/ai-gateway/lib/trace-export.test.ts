import { describe, expect, test } from "bun:test";
import { csvHeader, csvLine } from "./trace-export";
import type { TraceRow } from "./traces";

const ROW: TraceRow = {
  id: "0199c0de-1234-7abc-8def-0123456789ab",
  keyId: "0199c0de-1234-7abc-8def-0123456789ac",
  keyName: "laptop",
  modelId: "qwen",
  endpoint: "chat.completions",
  source: "api",
  status: "ok",
  httpStatus: 200,
  errorType: null,
  stream: true,
  startedAt: 1_800_000_000_000,
  queueMs: 1,
  ttftMs: 120,
  durationMs: 900,
  promptTokens: 1234,
  cachedTokens: 1000,
  completionTokens: 56,
  cost: 0.0012,
  sessionId: "chat-1",
  tags: ["home"],
  toolNames: ["search"],
  inputPreview: "Hi",
  outputPreview: "Hello",
};

/** RFC 4180, one record. */
function cells(record: string): string[] {
  const text = record.replace(/\r?\n$/, "");
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      out.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      throw new Error("a record broke over an unquoted line");
    } else cell += char;
  }
  return [...out, cell];
}

const TEXT_FIELDS = [
  "keyName",
  "modelId",
  "errorType",
  "sessionId",
  "inputPreview",
  "outputPreview",
] as const satisfies readonly (keyof TraceRow)[];

describe("a trace as CSV", () => {
  test("has a cell per column", () => {
    expect(cells(csvLine(ROW))).toHaveLength(cells(csvHeader).length);
  });

  test("names each column once", () => {
    const names = cells(csvHeader);
    expect(new Set(names).size).toBe(names.length);
    expect(names).not.toContain("");
  });

  test("keeps its columns through commas, quotes and line breaks", () => {
    const nasty = 'a, "b"\nc\r\nd';
    const row = { ...ROW, keyName: nasty, tags: ["x,y", '"z"'] };
    const read = cells(csvLine(row));
    expect(read).toHaveLength(cells(csvHeader).length);
    expect(read).toContain(nasty);
  });

  test("keeps its columns when everything optional is empty", () => {
    const row: TraceRow = {
      ...ROW,
      keyId: null,
      httpStatus: null,
      queueMs: null,
      ttftMs: null,
      durationMs: null,
      promptTokens: null,
      cachedTokens: null,
      completionTokens: null,
      cost: null,
      sessionId: null,
      tags: [],
      toolNames: [],
      inputPreview: "",
      outputPreview: "",
    };
    const read = cells(csvLine(row));
    expect(read).toHaveLength(cells(csvHeader).length);
    expect(read).not.toContain("null");
    expect(read).not.toContain("undefined");
  });

  for (const sign of ["=", "+", "-", "@"]) {
    const formula = `${sign}HYPERLINK("https://x.test","y")`;

    test.each(TEXT_FIELDS)(`defuses a ${sign} formula in %s`, (field) => {
      const read = cells(csvLine({ ...ROW, [field]: formula }));
      expect(read.filter((cell) => /^[=+\-@]/.test(cell))).toEqual([]);
    });

    test(`defuses a ${sign} formula in tags and tool names`, () => {
      const read = cells(
        csvLine({ ...ROW, tags: [formula], toolNames: [formula] }),
      );
      expect(read.filter((cell) => /^[=+\-@]/.test(cell))).toEqual([]);
    });

    test(`keeps the text of a defused ${sign} formula`, () => {
      const read = cells(csvLine({ ...ROW, keyName: formula }));
      expect(read.some((cell) => cell.includes(formula))).toBe(true);
    });
  }
});
