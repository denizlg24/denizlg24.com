import { describe, expect, test } from "bun:test";
import { textStream } from "./text-stream";

const line = (n: number) => `${n}\n`;
const settle = () => Bun.sleep(20);

function counter(limit = Number.POSITIVE_INFINITY) {
  const seen = { pulled: 0, stopped: false };
  async function* source() {
    try {
      while (seen.pulled < limit) {
        seen.pulled += 1;
        yield seen.pulled;
      }
    } finally {
      seen.stopped = true;
    }
  }
  return { seen, source: source() };
}

async function chunksOf(stream: ReadableStream<Uint8Array>) {
  const chunks: string[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(new TextDecoder().decode(value));
  }
}

describe("a text stream", () => {
  test("writes the head, then a chunk per batch", async () => {
    expect(await chunksOf(textStream(counter(3).source, line, "head\n"))) //
      .toEqual(["head\n", "1\n", "2\n", "3\n"]);
  });

  test("starts with the first batch without a head", async () => {
    expect(await chunksOf(textStream(counter(2).source, line))).toEqual([
      "1\n",
      "2\n",
    ]);
  });

  test("is only the head for an empty source", async () => {
    expect(await chunksOf(textStream(counter(0).source, line, "h"))).toEqual([
      "h",
    ]);
    expect(await chunksOf(textStream(counter(0).source, line))).toEqual([]);
  });

  test("waits for asynchronous text and keeps the order", async () => {
    const slowFirst = async (n: number) => {
      await Bun.sleep(n === 1 ? 10 : 0);
      return line(n);
    };
    expect(await chunksOf(textStream(counter(3).source, slowFirst))).toEqual([
      "1\n",
      "2\n",
      "3\n",
    ]);
  });

  test("encodes as UTF-8", async () => {
    expect(
      await new Response(textStream(counter(1).source, () => "é€😀", "ü")) //
        .text(),
    ).toBe("üé€😀");
  });

  test("stops the source when it is cancelled", async () => {
    const { seen, source } = counter();
    const reader = textStream(source, line, "head").getReader();
    await reader.read();
    await reader.read();
    await reader.cancel();
    await settle();
    expect(seen.stopped).toBe(true);
    const pulled = seen.pulled;
    await settle();
    expect(seen.pulled).toBe(pulled);
  });

  test("hands a source's error to the reader after what came before", async () => {
    async function* failing() {
      yield 1;
      throw new Error("connection lost");
    }
    const reader = textStream(failing(), line).getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("1\n");
    await expect(reader.read()).rejects.toThrow("connection lost");
  });

  test("does not read ahead of its reader", async () => {
    const { seen, source } = counter();
    const reader = textStream(source, line, "head").getReader();
    await settle();
    expect(seen.pulled).toBeLessThanOrEqual(2);
    for (let i = 0; i < 5; i += 1) await reader.read();
    await settle();
    expect(seen.pulled).toBeLessThanOrEqual(7);
    await reader.cancel();
  });
});
