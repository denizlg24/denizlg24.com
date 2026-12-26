import { describe, expect, test } from "bun:test";
import { withKeepalive } from "./sse";

const keepalive = ": keepalive\n\n";
const event = (id: number) => `data: ${id}\n\n`;

/** A response whose body the test writes to by hand. */
function source(init?: ResponseInit) {
  const encoder = new TextEncoder();
  const cancelled: unknown[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(created) {
      controller = created;
    },
    cancel(reason) {
      cancelled.push(reason);
    },
  });
  return {
    response: new Response(body, init),
    cancelled,
    send: (text: string) => controller?.enqueue(encoder.encode(text)),
    end: () => controller?.close(),
    fail: (error: Error) => controller?.error(error),
  };
}

function readerOf(response: Response) {
  if (!response.body) throw new Error("The response has no body.");
  return response.body.getReader();
}

async function chunksOf(response: Response) {
  const reader = readerOf(response);
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(decoder.decode(value));
  }
}

describe("a stream with keepalives", () => {
  test("passes every chunk through unchanged and in order", async () => {
    const upstream = source();
    const chunks = chunksOf(withKeepalive(upstream.response, 5_000));
    upstream.send(event(1));
    upstream.send(event(2));
    await Bun.sleep(5);
    upstream.send("data: žluťoučký 🐎\n\n");
    upstream.send(event(4));
    upstream.end();
    expect(await chunks).toEqual([
      event(1),
      event(2),
      "data: žluťoučký 🐎\n\n",
      event(4),
    ]);
  });

  test("needs no interval", async () => {
    const upstream = source();
    const chunks = chunksOf(withKeepalive(upstream.response));
    upstream.send(event(1));
    upstream.end();
    expect(await chunks).toEqual([event(1)]);
  });

  test("keeps the status and headers", async () => {
    const upstream = source({
      status: 202,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "x-thread": "abc",
      },
    });
    const response = withKeepalive(upstream.response, 5_000);
    expect(response.status).toBe(202);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("x-thread")).toBe("abc");
    upstream.end();
    expect(await chunksOf(response)).toEqual([]);
  });

  test("writes a keepalive for each interval of silence between chunks", async () => {
    const every = 50;
    const upstream = source();
    const started = performance.now();
    const chunks = chunksOf(withKeepalive(upstream.response, every));
    upstream.send(event(1));
    await Bun.sleep(every * 4.5);
    upstream.send(event(2));
    const silent = performance.now() - started;
    upstream.end();
    const received = await chunks;
    expect(received[0]).toBe(event(1));
    expect(received.at(-1)).toBe(event(2));
    const between = received.slice(1, -1);
    expect(new Set(between)).toEqual(new Set([keepalive]));
    expect(between.length).toBeGreaterThanOrEqual(3);
    expect(between.length).toBeLessThanOrEqual(Math.floor(silent / every));
  });

  test("writes a keepalive when the source has not sent anything yet", async () => {
    const upstream = source();
    const reader = readerOf(withKeepalive(upstream.response, 30));
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toBe(keepalive);
    await reader.cancel();
  });

  test("writes none while chunks arrive faster than the interval", async () => {
    const upstream = source();
    const chunks = chunksOf(withKeepalive(upstream.response, 200));
    const sent = Array.from({ length: 12 }, (_, index) => event(index));
    for (const chunk of sent) {
      upstream.send(chunk);
      await Bun.sleep(40);
    }
    upstream.end();
    expect(await chunks).toEqual(sent);
  });

  test("ends with the source, without waiting for the interval", async () => {
    const upstream = source();
    const chunks = chunksOf(withKeepalive(upstream.response, 60_000));
    upstream.send(event(1));
    upstream.end();
    expect(await chunks).toEqual([event(1)]);
  });

  test("writes nothing after the source ends, even when read late", async () => {
    const upstream = source();
    const response = withKeepalive(upstream.response, 30);
    upstream.send(event(1));
    upstream.end();
    await Bun.sleep(120);
    expect(await chunksOf(response)).toEqual([event(1)]);
  });

  test("fails when the source fails, after a silence too", async () => {
    const upstream = source();
    const reader = readerOf(withKeepalive(upstream.response, 30));
    upstream.send(event(1));
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(event(1));
    expect(decoder.decode((await reader.read()).value)).toBe(keepalive);
    upstream.fail(new Error("upstream went away"));
    const drained = async () => {
      while (!(await reader.read()).done);
    };
    await expect(drained()).rejects.toThrow("upstream went away");
    await Bun.sleep(100);
  });

  test("cancelling it cancels the source with the same reason", async () => {
    const upstream = source();
    const reader = readerOf(withKeepalive(upstream.response, 30));
    upstream.send(event(1));
    await reader.read();
    const reason = new Error("the reader left");
    await reader.cancel(reason);
    expect(upstream.cancelled).toHaveLength(1);
    expect(upstream.cancelled[0]).toBe(reason);
    await Bun.sleep(100);
  });

  test("a response without a body is returned as is", () => {
    const response = new Response(null, { status: 204 });
    expect(withKeepalive(response, 30)).toBe(response);
  });
});
