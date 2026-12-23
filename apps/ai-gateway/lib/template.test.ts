import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "@repo/llm-core/contract";
import { fillVariables, variablesOf } from "./template";

const fill = (content: string, values: Record<string, string>) =>
  fillVariables([{ role: "user", content }], values)[0]?.content;

describe("filling variables", () => {
  test("replaces every occurrence of a known name", () => {
    expect(fill("{{name}}, hi {{name}}{{mark}}", { name: "Ada", mark: "!" })) //
      .toBe("Ada, hi Ada!");
  });

  test("fills every message, keeping roles and order", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "Be {{tone}}." },
      { role: "user", content: "Plain" },
      { role: "assistant", content: "{{tone}} it is" },
    ];
    expect(fillVariables(messages, { tone: "kind" })).toEqual([
      { role: "system", content: "Be kind." },
      { role: "user", content: "Plain" },
      { role: "assistant", content: "kind it is" },
    ]);
  });

  test("leaves its input alone", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "{{a}}" }];
    fillVariables(messages, { a: "1" });
    expect(messages).toEqual([{ role: "user", content: "{{a}}" }]);
  });

  test("puts an empty value in", () => {
    expect(fill("[{{a}}]", { a: "" })).toBe("[]");
  });

  test("leaves unknown names as written", () => {
    expect(fill("{{a}} {{b}}", { a: "1" })).toBe("1 {{b}}");
    expect(fill("{{a}}", {})).toBe("{{a}}");
  });

  test.each([
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "valueOf",
  ])("leaves {{%s}} as written when it is no variable", (name) => {
    expect(fill(`x {{${name}}} y`, { a: "1" })).toBe(`x {{${name}}} y`);
  });

  test("fills a variable that is called constructor", () => {
    expect(fill("{{constructor}}", { constructor: "Bob" })).toBe("Bob");
  });

  test.each(["$&", "$1", "$$", "$`", "$'", "\\", "\\n"])(
    "inserts %s literally",
    (value) => {
      expect(fill("<{{a}}>", { a: value })).toBe(`<${value}>`);
    },
  );

  test("does not expand a placeholder inside a value", () => {
    expect(fill("{{a}} {{b}}", { a: "{{b}}", b: "{{a}}" })).toBe("{{b}} {{a}}");
    expect(fill("{{a}}", { a: "{{a}}" })).toBe("{{a}}");
  });

  test("leaves text that is no placeholder alone", () => {
    const text = '{"a": 1} {a} {{}} }}a{{';
    expect(fill(text, { a: "1" })).toBe(text);
  });
});

describe("the variables of a prompt", () => {
  test("are each name once, in the order they first appear", () => {
    expect(
      variablesOf([
        { role: "system", content: "{{b}} {{a}} {{b}}" },
        { role: "user", content: "{{c}} {{a}}" },
      ]),
    ).toEqual(["b", "a", "c"]);
  });

  test("are none for plain text", () => {
    expect(variablesOf([{ role: "user", content: "{a} hi" }])).toEqual([]);
    expect(variablesOf([])).toEqual([]);
  });
});
