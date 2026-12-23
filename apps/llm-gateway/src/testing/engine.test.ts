import { afterEach, describe, expect, test } from "bun:test";
import {
  deadUrl,
  die,
  engineError,
  type FakeEngine,
  send,
  sse,
  startEngine,
  wait,
} from "./engine";
import { pick } from "./json";
import { gate, poll } from "./poll";
import { SseReader } from "./sse";
import { streamEvents } from "./wire";

const engines: FakeEngine[] = [];
const engine = () => {
  const started = startEngine();
  engines.push(started);
  return started;
};
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.stop()));
});

const post = (url: string, body: object, signal?: AbortSignal) =>
  fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

describe("fake engine", () => {
  test("streams a chat answer ending in usage and [DONE]", async () => {
    const e = engine();
    const response = await post(e.url, {
      model: "m",
      stream: true,
      stream_options: { include_usage: true },
    });
    const reader = new SseReader(response);
    await reader.finish();
    expect(reader.events.at(-1)?.data).toBe("[DONE]");
    expect(pick(reader.payloads.at(-1), "usage", "total_tokens")).toBe(31);
    expect(pick(reader.payloads.at(-1), "timings", "prompt_n")).toBe(20);
    expect(e.calls.length).toBe(1);
    expect(e.calls[0]?.finished).toBe(true);
    expect(e.active).toBe(0);
  });

  test("delivers what it sent while the rest is held back", async () => {
    const e = engine();
    const hold = gate();
    e.script = (call) => {
      const [first = "", ...rest] = streamEvents(call);
      return sse([send(first), wait(hold.opened), send(rest.join(""))]);
    };
    const reader = new SseReader(await post(e.url, { stream: true }));
    expect((await reader.nextEvent()).data).toContain("assistant");
    expect(e.active).toBe(1);
    hold.open();
    await reader.finish();
    expect(reader.events.at(-1)?.data).toBe("[DONE]");
  });

  test("is free as soon as the end of an answer can be read", async () => {
    const e = engine();
    for (let i = 0; i < 50; i += 1) {
      const reader = new SseReader(await post(e.url, { stream: true }));
      await reader.until("[DONE]");
      expect(e.active).toBe(0);
      expect(e.calls[i]?.finished).toBe(true);
      await reader.finish();
      expect(e.calls[i]?.disconnected).toBe(false);
    }
  });

  test("notices a caller that leaves before and during the answer", async () => {
    const e = engine();
    const never = gate();
    e.script = async (call, index) => {
      if (index === 0) await never.opened;
      return sse([send(streamEvents(call)[0] ?? ""), wait(never.opened)]);
    };
    const early = new AbortController();
    const pending = post(e.url, { stream: true }, early.signal).catch(
      () => null,
    );
    await poll("the first call", () => e.calls.length === 1);
    early.abort();
    await pending;
    await poll("the first disconnect", () => e.calls[0]?.disconnected);

    const late = new AbortController();
    const response = await post(e.url, { stream: true }, late.signal);
    await new SseReader(response).nextEvent();
    late.abort();
    await poll("the second disconnect", () => e.calls[1]?.disconnected);
    expect(e.active).toBe(0);
    never.open();
  });

  test("dying cuts the connection instead of ending the body", async () => {
    const e = engine();
    e.script = (call) => sse([send(streamEvents(call)[0] ?? ""), die]);
    const response = await post(e.url, { stream: true });
    const reader = new SseReader(response);
    await reader.nextEvent();
    await expect(reader.next()).rejects.toThrow();
  });

  test("fails with a status and refuses connections at a dead address", async () => {
    const e = engine();
    e.script = () => engineError(503, "Loading model");
    const response = await post(e.url, {});
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("Loading model");
    await expect(post(await deadUrl(), {})).rejects.toThrow();
  });
});
