import { describe, expect, test } from "bun:test";
import { redactText, StreamRedactor } from "./redact";

const KEY = `llms_${"aB3-_xYz9Q".repeat(4)}k7P`;
const OTHER = `llms_${"Zz9".repeat(14)}q`;

function stream(chunks: string[], secrets: string[] = [KEY]): string {
  const redactor = new StreamRedactor(secrets);
  return (
    chunks.map((chunk) => redactor.push(chunk)).join("") + redactor.flush()
  );
}

/** The parts around the key survive; the key's place holds something else. */
function expectMasked(output: string, before: string, after: string) {
  expect(output).toHaveLength(before.length + KEY.length + after.length);
  expect(output.startsWith(before)).toBe(true);
  expect(output.endsWith(after)).toBe(true);
  const mask = output.slice(before.length, before.length + KEY.length);
  for (let at = 0; at + 6 <= KEY.length; at += 1) {
    expect(mask).not.toContain(KEY.slice(at, at + 6));
  }
}

describe("StreamRedactor", () => {
  test("covers a key with as many characters", () => {
    expectMasked(stream([`export KEY=${KEY}\r\n> `]), "export KEY=", "\r\n> ");
  });

  test("covers a key split at any point", () => {
    for (let at = 1; at < KEY.length; at += 1) {
      const output = stream([`a ${KEY.slice(0, at)}`, `${KEY.slice(at)} b`]);
      expectMasked(output, "a ", " b");
    }
  });

  test("covers a key arriving one character at a time", () => {
    expectMasked(stream([...`a ${KEY} b`]), "a ", " b");
  });

  test("never lets the start of a key out before the rest arrives", () => {
    const redactor = new StreamRedactor([KEY]);
    const first = redactor.push(`a ${KEY.slice(0, 20)}`);
    expect(first).not.toContain(KEY.slice(0, 6));
    expect("a ".startsWith(first)).toBe(true);
  });

  test("covers every one of several keys, back to back and repeated", () => {
    const text = `${KEY}${KEY}${OTHER} ${OTHER}|${KEY}`;
    for (const size of [1, 7, 48, 49, 1_000]) {
      const chunks = text.match(new RegExp(`.{1,${size}}`, "g")) ?? [];
      const output = stream(chunks, [KEY, OTHER]);
      expect(output).toHaveLength(text.length);
      expect(output).not.toContain(KEY);
      expect(output).not.toContain(OTHER);
      expect(output[text.indexOf(" ")]).toBe(" ");
      expect(output[text.indexOf("|")]).toBe("|");
    }
  });

  test("covers a key that follows its own beginning", () => {
    const before = `llms_${KEY.slice(0, 12)}`;
    for (let at = 1; at < before.length + KEY.length; at += 1) {
      const text = `${before}${KEY}!`;
      const output = stream([text.slice(0, at), text.slice(at)]);
      expect(output).toHaveLength(text.length);
      expect(output).not.toContain(KEY);
      expect(output.endsWith("!")).toBe(true);
    }
  });

  test("text without the key passes through unchanged, however it is cut", () => {
    const text =
      "\u001b[2J╭─ héllo 🙂 ─╮ llms_ llms_short llm llms_aB3-_xYz9 done llms";
    for (const size of [1, 2, 5, 13, 200]) {
      const chunks: string[] = [];
      for (let at = 0; at < text.length; at += size) {
        chunks.push(text.slice(at, at + size));
      }
      expect(stream(chunks)).toBe(text);
    }
  });

  test("the end of the stream gives back what it was still holding", () => {
    const held = `tail ${KEY.slice(0, -1)}`;
    expect(stream([held])).toBe(held);
    expect(stream(["tail l"])).toBe("tail l");
    const redactor = new StreamRedactor([KEY]);
    redactor.push("llms_");
    redactor.flush();
    expect(redactor.flush()).toBe("");
  });

  test("with nothing to hide everything passes at once", () => {
    for (const secrets of [[], [""]]) {
      const redactor = new StreamRedactor(secrets);
      expect(redactor.push("llms_abc")).toBe("llms_abc");
      expect(redactor.flush()).toBe("");
    }
  });
});

describe("redactText", () => {
  test("covers every occurrence and nothing else", () => {
    const output = redactText(`x ${KEY} y ${KEY} z`, [KEY]);
    expect(output).not.toContain(KEY);
    expect(output).toMatch(/^x .+ y .+ z$/);
    expect(redactText("no key here: llms_", [KEY])).toBe("no key here: llms_");
  });
});
