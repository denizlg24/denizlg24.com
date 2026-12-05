import { describe, expect, mock, test } from "bun:test";

process.env.MONGODB_URI ??= "mongodb://127.0.0.1:27017/test";
process.env.MONGO_RESOURCE_URI ??= "mongodb://127.0.0.1:27017/test-resources";
process.env.AI_GATEWAY_API_KEY ??= "test-gateway-key";
process.env.RESEND_API_KEY ??= "test-resend-key";

mock.module("server-only", () => ({}));
mock.module("@/lib/mongodb", () => ({ connectDB: async () => {} }));
mock.module("@/models/LlmUsage", () => ({
  LlmUsage: { create: async () => ({}) },
}));

const { toolOutputText } = await import("./tools");

const LIMIT = 16_000;

describe("toolOutputText", () => {
  test("passes a string through", () => {
    expect(toolOutputText("Alarm set for 07:00")).toBe("Alarm set for 07:00");
    expect(toolOutputText("")).toBe("");
  });

  test("joins the text parts of a content array with newlines", () => {
    expect(
      toolOutputText({
        content: [
          { type: "text", text: "first" },
          { type: "text", text: "second" },
        ],
      }),
    ).toBe("first\nsecond");
  });

  test("renders non-text content parts as omitted placeholders", () => {
    expect(
      toolOutputText({
        content: [
          { type: "text", text: "Here is the chart" },
          { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
          { type: "resource", resource: { uri: "file:///x" } },
          { type: "text", text: "done" },
        ],
      }),
    ).toBe("Here is the chart\n[image omitted]\n[resource omitted]\ndone");
  });

  test("an empty content array yields empty text", () => {
    expect(toolOutputText({ content: [] })).toBe("");
  });

  test("serialises any other object as JSON", () => {
    expect(toolOutputText({ ok: true, id: "a1" })).toBe(
      '{"ok":true,"id":"a1"}',
    );
    expect(toolOutputText({ content: "not an array" })).toBe(
      '{"content":"not an array"}',
    );
    expect(toolOutputText([1, 2, 3])).toBe("[1,2,3]");
  });

  test("serialises primitives as JSON", () => {
    expect(toolOutputText(42)).toBe("42");
    expect(toolOutputText(true)).toBe("true");
    expect(toolOutputText(null)).toBe("null");
  });

  test("renders undefined as null", () => {
    expect(toolOutputText(undefined)).toBe("null");
  });

  test("leaves output of exactly the limit untouched", () => {
    const text = "a".repeat(LIMIT);
    expect(toolOutputText(text)).toBe(text);
  });

  test("cuts a long string to the limit and appends a truncation note", () => {
    const text = `${"a".repeat(LIMIT)}TAIL`;
    const output = toolOutputText(text);
    expect(output.slice(0, LIMIT)).toBe("a".repeat(LIMIT));
    expect(output.slice(LIMIT, LIMIT + 1)).toBe("\n");
    expect(output.slice(LIMIT + 1).startsWith("[Truncated")).toBe(true);
    expect(output).not.toContain("TAIL");
  });

  test("truncates one character over the limit", () => {
    const output = toolOutputText("b".repeat(LIMIT + 1));
    expect(output.slice(0, LIMIT + 1)).toBe(`${"b".repeat(LIMIT)}\n`);
    expect(output.slice(LIMIT + 1).startsWith("[Truncated")).toBe(true);
  });

  test("truncates long serialised JSON the same way", () => {
    const value = { rows: Array.from({ length: 4000 }, (_, i) => `row-${i}`) };
    const json = JSON.stringify(value);
    expect(json.length).toBeGreaterThan(LIMIT);
    const output = toolOutputText(value);
    expect(output.slice(0, LIMIT)).toBe(json.slice(0, LIMIT));
    expect(output.slice(LIMIT, LIMIT + 1)).toBe("\n");
    expect(output.slice(LIMIT + 1).startsWith("[Truncated")).toBe(true);
  });

  test("truncates long joined content text the same way", () => {
    const part = "c".repeat(10_000);
    const output = toolOutputText({
      content: [
        { type: "text", text: part },
        { type: "text", text: part },
      ],
    });
    const joined = `${part}\n${part}`;
    expect(output.slice(0, LIMIT)).toBe(joined.slice(0, LIMIT));
    expect(output.slice(LIMIT, LIMIT + 1)).toBe("\n");
    expect(output.slice(LIMIT + 1).startsWith("[Truncated")).toBe(true);
  });
});
