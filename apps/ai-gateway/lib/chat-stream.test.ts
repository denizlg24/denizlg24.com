import { describe, expect, test } from "bun:test";
import { type ChatEvent, chatEvents } from "./chat-stream";

const data = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
const delta = (value: object) =>
  data({ choices: [{ index: 0, delta: value, finish_reason: null }] });

async function read(chunks: readonly Uint8Array[]): Promise<ChatEvent[]> {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const events: ChatEvent[] = [];
  for await (const batch of chatEvents(body)) events.push(...batch);
  return events;
}
const readText = (text: string) => read([new TextEncoder().encode(text)]);
const joined = (events: readonly ChatEvent[], kind: "text" | "reasoning") =>
  events.map((event) => (event.kind === kind ? event.text : "")).join("");

describe("a chat stream", () => {
  test("reads text, the finish reason and usage", async () => {
    const events = await readText(
      delta({ role: "assistant", content: "Hel" }) +
        delta({ content: "lo" }) +
        data({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
        data({
          choices: [],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 2,
            prompt_tokens_details: { cached_tokens: 8 },
          },
        }) +
        "data: [DONE]\n\n",
    );
    expect(joined(events, "text")).toBe("Hello");
    expect(events).toContainEqual({ kind: "finish", reason: "stop" });
    expect(events).toContainEqual({
      kind: "usage",
      input: 12,
      cached: 8,
      output: 2,
    });
  });

  test("reads the same cut at every byte", async () => {
    const bytes = new TextEncoder().encode(
      `${delta({ content: "é€" }) + delta({ content: "😀!" })}data: [DONE]\n\n`,
    );
    const single = Array.from(bytes, (byte) => Uint8Array.of(byte));
    expect(joined(await read(single), "text")).toBe("é€😀!");
    for (let at = 1; at < bytes.length; at += 1) {
      const events = await read([bytes.slice(0, at), bytes.slice(at)]);
      expect(joined(events, "text")).toBe("é€😀!");
    }
  });

  test("reads an error sent in the stream", async () => {
    const events = await readText(
      delta({ content: "Hi" }) +
        data({ error: { message: "engine gone", type: "upstream_error" } }),
    );
    expect(joined(events, "text")).toBe("Hi");
    expect(events).toContainEqual({ kind: "error", message: "engine gone" });
  });

  test("is not stopped by comments or a malformed event", async () => {
    const events = await readText(
      `: ping\n\ndata: {oops\n\n${delta({ content: "ok" })}`,
    );
    expect(joined(events, "text")).toBe("ok");
  });
});
