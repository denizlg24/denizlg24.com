import { describe, expect, test } from "bun:test";
import {
  chunksOf,
  type ItemInput,
  parseLines,
  withoutItems,
} from "./dataset-lines";

const item = (content: string, expected: string | null = null): ItemInput => ({
  messages: [{ role: "user", content }],
  variables: { topic: content },
  expected,
});
const jsonl = (...items: ItemInput[]) =>
  items.map((entry) => JSON.stringify(entry)).join("\n");
const written = (source: string) =>
  source.split("\n").filter((line) => line.trim() !== "");
const itemAt = (source: string, index: number) => {
  const lines = parseLines(source);
  const found = lines[index]?.item;
  if (!found) throw new Error(`line ${index} holds no item`);
  return { lines, found };
};

describe("reading an import", () => {
  test("gives each line its number and item", () => {
    expect(parseLines(jsonl(item("a", "A"), item("b")))).toEqual([
      { line: 1, item: item("a", "A"), issue: null },
      { line: 2, item: item("b"), issue: null },
    ]);
  });

  test("names what is wrong with a line and reads the others", () => {
    const lines = parseLines(`{oops\n${jsonl(item("b"))}\n{"messages":[]}`);
    expect(lines.map((line) => line.line)).toEqual([1, 2, 3]);
    expect(lines.map((line) => line.item)).toEqual([null, item("b"), null]);
    expect(lines[0]?.issue).toBeTruthy();
    expect(lines[1]?.issue).toBeNull();
    expect(lines[2]?.issue).toBeTruthy();
  });

  test("reads Windows line endings", () => {
    const source = jsonl(item("a"), item("b")).replace("\n", "\r\n");
    expect(parseLines(source).map((line) => line.item)).toEqual([
      item("a"),
      item("b"),
    ]);
  });

  test("is empty for empty text", () => {
    expect(parseLines("")).toEqual([]);
  });
});

describe("what is left once some items are stored", () => {
  test("loses the stored lines and is numbered again", () => {
    const source = jsonl(item("a"), item("b"), item("c"), item("d"));
    const lines = parseLines(source);
    const stored = new Set(
      [lines[0]?.item, lines[2]?.item].filter((entry) => entry != null),
    );
    const left = withoutItems(source, lines, stored);
    expect(written(left.source)).toEqual(written(jsonl(item("b"), item("d"))));
    expect(left.lines).toEqual([
      { line: 1, item: item("b"), issue: null },
      { line: 2, item: item("d"), issue: null },
    ]);
  });

  test("keeps the lines that could not be read, with their issue", () => {
    const source = `${jsonl(item("a"))}\n{oops\n${jsonl(item("c"))}`;
    const { lines, found } = itemAt(source, 0);
    const left = withoutItems(source, lines, new Set([found]));
    expect(written(left.source)).toEqual(["{oops", jsonl(item("c"))]);
    expect(left.lines[0]).toEqual({
      line: 1,
      item: null,
      issue: lines[1]?.issue ?? null,
    });
    expect(left.lines[1]).toEqual({ line: 2, item: item("c"), issue: null });
  });

  test("keeps a line that reads the same as a stored one", () => {
    const source = jsonl(item("a"), item("a"), item("b"));
    const { lines, found } = itemAt(source, 0);
    const left = withoutItems(source, lines, new Set([found]));
    expect(written(left.source)).toEqual(written(jsonl(item("a"), item("b"))));
    expect(left.lines).toHaveLength(2);
  });

  test("numbers the rest as reading the remaining text would", () => {
    const [a, b, c] = [item("a"), item("b"), item("c")].map((entry) =>
      jsonl(entry),
    );
    for (const source of [
      `${a}\n\n${b}\n${c}`,
      `\n${a}\n${b}\n\n\n${c}\n`,
      `${a}\r\n${b}\r\n${c}\r\n`,
    ]) {
      for (const index of [0, 1, 2]) {
        const lines = parseLines(source);
        const items = lines.flatMap((line) => (line.item ? [line.item] : []));
        const stored = new Set(items.filter((_, at) => at === index));
        const left = withoutItems(source, lines, stored);
        expect(left.lines).toEqual(parseLines(left.source));
        expect(left.lines.map((line) => line.item)).toEqual(
          items.filter((_, at) => at !== index),
        );
      }
    }
  });

  test("is everything when nothing was stored", () => {
    const source = jsonl(item("a"), item("b"));
    const lines = parseLines(source);
    const left = withoutItems(source, lines, new Set());
    expect(written(left.source)).toEqual(written(source));
    expect(left.lines).toEqual(lines);
  });

  test("is nothing when everything was", () => {
    const source = jsonl(item("a"), item("b"));
    const lines = parseLines(source);
    const stored = new Set(
      lines.flatMap((line) => (line.item ? [line.item] : [])),
    );
    const left = withoutItems(source, lines, stored);
    expect(left.source.trim()).toBe("");
    expect(left.lines).toEqual([]);
  });
});

describe("chunks of an import", () => {
  test("hold every item once, in order, and are never empty", () => {
    const items = Array.from({ length: 2345 }, (_, n) => item(String(n)));
    const chunks = chunksOf(items);
    expect(chunks.flat()).toEqual(items);
    expect(chunks.every((chunk) => chunk.length > 0)).toBe(true);
  });

  test("split large items by size", () => {
    const items = Array.from({ length: 40 }, () => item("x".repeat(500_000)));
    const chunks = chunksOf(items);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toHaveLength(40);
  });

  test("are none for no items", () => {
    expect(chunksOf([])).toEqual([]);
  });
});
