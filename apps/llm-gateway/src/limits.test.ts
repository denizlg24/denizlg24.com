import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { usageCounters } from "@repo/llm-core/schema";
import {
  finalTracesOf,
  roomInMinute,
  type SeededKey,
  seedUsage,
  type UsageWindow,
  usageOf,
  windowStart,
} from "./testing/database";
import { engineError, send, sse, wait } from "./testing/engine";
import {
  createWorld,
  expectAnthropicError,
  expectOpenAiError,
  suite,
  untilQueued,
  userMessage,
  type World,
} from "./testing/harness";
import type { JsonObject } from "./testing/json";
import { gate, poll } from "./testing/poll";
import { SseReader } from "./testing/sse";
import { answer, streamEvents, TOTAL_TOKENS } from "./testing/wire";

setDefaultTimeout(20_000);

const statuses = (responses: Response[]) =>
  responses.map((response) => response.status);
const count = (responses: Response[], status: number) =>
  statuses(responses).filter((s) => s === status).length;
const settle = (responses: Response[]) =>
  Promise.all(responses.map((response) => response.text()));

suite("request limits", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test("let exactly the limit through under concurrent requests", async () => {
    const scene = await world.scene({
      model: { concurrency: 8, maxQueue: 100 },
      key: { requestsPerMinute: 7 },
    });
    await roomInMinute();
    const responses = await Promise.all(
      Array.from({ length: 30 }, () => scene.chat()),
    );
    await settle(responses);
    expect([count(responses, 200), count(responses, 429)]).toEqual([7, 23]);
    expect(scene.engine.calls.length).toBe(7);
    expect((await usageOf(world.db, scene.key.id, "minute")).requests).toBe(7);
  });

  test("are shared by two gateways on one database", async () => {
    const scene = await world.scene({
      model: { concurrency: 8, maxQueue: 100 },
      key: { requestsPerDay: 5 },
    });
    const second = await world.start();
    const responses = await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        scene.chat({}, i % 2 === 0 ? {} : { gateway: second }),
      ),
    );
    await settle(responses);
    expect([count(responses, 200), count(responses, 429)]).toEqual([5, 11]);
  });

  test("are not consumed by requests another limit refused", async () => {
    const scene = await world.scene({
      key: { requestsPerMinute: 50, requestsPerDay: 1 },
    });
    expect((await scene.chat()).status).toBe(200);
    for (let i = 0; i < 3; i += 1) {
      await expectOpenAiError(await scene.chat(), 429, "rate_limit_exceeded");
    }
    expect((await usageOf(world.db, scene.key.id, "minute")).requests).toBe(1);
    expect((await usageOf(world.db, scene.key.id, "day")).requests).toBe(1);
  });

  test("are not consumed by prompts that are too long", async () => {
    const scene = await world.scene({
      key: { requestsPerMinute: 50, maxInputTokens: 10 },
    });
    const long = [userMessage("x".repeat(400))];
    await expectOpenAiError(
      await scene.chat({ messages: long }),
      400,
      "context_length_exceeded",
    );
    expect((await usageOf(world.db, scene.key.id, "minute")).requests).toBe(0);
  });

  const requestLimits = [
    { window: "minute", limit: "requestsPerMinute", says: /request.*minute/i },
    { window: "day", limit: "requestsPerDay", says: /request.*day/i },
  ] as const;
  const tokenLimits = [
    { window: "minute", limit: "tokensPerMinute", says: /token.*minute/i },
    { window: "day", limit: "tokensPerDay", says: /token.*day/i },
    { window: "month", limit: "tokensPerMonth", says: /token.*month/i },
  ] as const;

  async function expectRefusal(
    response: Response,
    window: UsageWindow,
    says: RegExp,
  ) {
    const left =
      (windowStart(window, new Date(), 1).getTime() - Date.now()) / 1000;
    const text = await expectOpenAiError(response, 429, "rate_limit_exceeded");
    expect(text).toMatch(says);
    const header = response.headers.get("retry-after") ?? "";
    expect(header).toMatch(/^\d+$/);
    // Rounding, and the second a slow machine may lose between the two clocks.
    expect(Math.abs(Number(header) - left)).toBeLessThanOrEqual(2);
  }

  test.each(requestLimits)(
    "$limit is named, with the time to the window's end",
    async ({ window, limit, says }) => {
      const scene = await world.scene({ key: { [limit]: 3 } });
      await roomInMinute(3);
      await seedUsage(world.db, scene.key.id, window, { requests: 3 });
      await expectRefusal(await scene.chat(), window, says);
      expect(scene.engine.calls.length).toBe(0);
    },
  );

  test.each(tokenLimits)(
    "$limit is named, with the time to the window's end",
    async ({ window, limit, says }) => {
      const scene = await world.scene({ key: { [limit]: 1000 } });
      await roomInMinute(3);
      await seedUsage(world.db, scene.key.id, window, { tokens: 1000 });
      await expectRefusal(await scene.chat(), window, says);
      expect(scene.engine.calls.length).toBe(0);
    },
  );

  test("leave last month, yesterday and the last minute out", async () => {
    const scene = await world.scene({
      key: {
        requestsPerMinute: 1,
        requestsPerDay: 1,
        tokensPerDay: 100,
        tokensPerMonth: 100,
      },
    });
    const now = new Date();
    await world.db.orm.insert(usageCounters).values(
      (["minute", "day", "month"] as const).map((window) => ({
        keyId: scene.key.id,
        window,
        windowStart: windowStart(window, now, -1),
        requests: 1000,
        tokens: 1_000_000,
      })),
    );
    expect((await scene.chat()).status).toBe(200);
  });

  test("apply to streams with a real 429, before the stream opens", async () => {
    const scene = await world.scene({ key: { requestsPerDay: 1 } });
    expect((await scene.chat()).status).toBe(200);
    await expectOpenAiError(
      await scene.chat({ stream: true }),
      429,
      "rate_limit_exceeded",
    );
  });

  test("are refused in Anthropic's shape to Anthropic callers", async () => {
    const scene = await world.scene({ key: { requestsPerDay: 1 } });
    const body = {
      model: scene.model.id,
      max_tokens: 5,
      messages: [userMessage("Hi")],
    };
    expect((await scene.post("/v1/messages", body)).status).toBe(200);
    const refused = await scene.post("/v1/messages", body);
    await expectAnthropicError(refused, 429);
    expect(refused.headers.get("retry-after")).toMatch(/^\d+$/);
  });

  test("count token-counting requests too", async () => {
    const scene = await world.scene({ key: { requestsPerMinute: 2 } });
    await roomInMinute();
    const body = { model: scene.model.id, messages: [userMessage("Hi")] };
    const path = "/v1/messages/count_tokens";
    expect((await scene.post(path, body)).status).toBe(200);
    expect((await scene.chat()).status).toBe(200);
    await expectAnthropicError(await scene.post(path, body), 429);
    expect(scene.engine.calls.length).toBe(2);
  });

  test("leave a rejected trace for each refusal", async () => {
    const scene = await world.scene({ key: { requestsPerDay: 1 } });
    await scene.chat();
    await scene.chat();
    const traces = await finalTracesOf(world.db, scene.key.id, 2);
    expect(traces.map((trace) => trace.status).sort()).toEqual([
      "ok",
      "rejected",
    ]);
    const refused = traces.find((trace) => trace.status === "rejected");
    expect(refused).toMatchObject({
      httpStatus: 429,
      errorType: "rate_limit_exceeded",
      keyName: scene.key.name,
      modelId: scene.model.id,
      endpoint: "chat.completions",
    });
    expect(refused?.finishedAt).toBeInstanceOf(Date);
  });
});

suite("token limits", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const charged = (key: SeededKey, tokens: number) =>
    poll(`${tokens} tokens charged`, async () => {
      const usage = await usageOf(world.db, key.id, "day");
      return usage.tokens >= tokens ? usage : null;
    });

  test("let a request run on the last token and refuse the next", async () => {
    const scene = await world.scene({ key: { tokensPerDay: 1000 } });
    await seedUsage(world.db, scene.key.id, "day", { tokens: 999 });
    expect((await scene.chat()).status).toBe(200);
    // Two seeded windows of 999 each, plus this request.
    await charged(scene.key, 999 * 2 + TOTAL_TOKENS);
    await expectOpenAiError(await scene.chat(), 429, "rate_limit_exceeded");
  });

  test("charge prompt and completion to every window", async () => {
    const scene = await world.scene({
      key: {
        tokensPerMinute: 10_000,
        tokensPerDay: 10_000,
        tokensPerMonth: 10_000,
      },
    });
    await (await scene.chat()).text();
    await new SseReader(await scene.chat({ stream: true })).finish();
    await charged(scene.key, 2 * TOTAL_TOKENS);
    for (const window of ["minute", "day", "month"] as const) {
      const { tokens } = await usageOf(world.db, scene.key.id, window);
      expect(tokens).toBe(62);
    }
  });

  test("lose nothing when requests end together", async () => {
    const scene = await world.scene({
      model: { concurrency: 10 },
      key: { tokensPerDay: 100_000 },
    });
    await settle(
      await Promise.all(Array.from({ length: 10 }, () => scene.chat())),
    );
    const usage = await charged(scene.key, 10 * TOTAL_TOKENS);
    expect(usage.tokens).toBe(310);
  });

  test("charge a cancelled request for what it used", async () => {
    const scene = await world.scene({ key: { tokensPerDay: 100_000 } });
    const never = gate();
    scene.engine.script = (call) =>
      sse([
        ...streamEvents(call, { content: Array(20).fill("word ") })
          .slice(0, 15)
          .map((text) => send(text)),
        wait(never.opened),
      ]);
    const caller = new AbortController();
    const response = await scene.chat(
      { stream: true, messages: [userMessage("Tell me a long story")] },
      { signal: caller.signal },
    );
    await new SseReader(response).until("word");
    caller.abort();
    const usage = await charged(scene.key, 1);
    expect(usage.tokens).toBeGreaterThan(0);
    never.open();
  });
});

suite("concurrent requests of a key", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test("never exceed maxConcurrent, running and queued together", async () => {
    const scene = await world.scene({
      model: { concurrency: 1 },
      key: { maxConcurrent: 3 },
    });
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const refused: Response[] = [];
    const all = Array.from({ length: 12 }, async () => {
      const response = await scene.chat();
      if (response.status === 429) refused.push(response);
      return response;
    });
    await poll("nine refusals", () => refused.length === 9);
    await untilQueued(world.gateway, scene.model.id, 2);
    hold.open();
    const responses = await Promise.all(all);
    expect([count(responses, 200), count(responses, 429)]).toEqual([3, 9]);
    for (const response of refused) {
      await expectOpenAiError(response, 429, "rate_limit_exceeded");
    }
  });

  test("do not count against another key", async () => {
    const scene = await world.scene({
      model: { concurrency: 4 },
      key: { maxConcurrent: 1 },
    });
    const other = await scene.addKey({ maxConcurrent: 1 });
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const first = scene.chat();
    const second = scene.chat({}, { key: other });
    await poll("both to run", () => scene.engine.active === 2);
    hold.open();
    expect(statuses(await Promise.all([first, second]))).toEqual([200, 200]);
  });

  test("may follow one another without a pause", async () => {
    const scene = await world.scene({ key: { maxConcurrent: 1 } });
    for (let i = 0; i < 6; i += 1) {
      const response = await scene.chat({ stream: i % 2 === 1 });
      expect(response.status).toBe(200);
      await response.text();
    }
  });

  test("get their place back after an error or a disconnect", async () => {
    const scene = await world.scene({ key: { maxConcurrent: 1 } });
    const never = gate();
    scene.engine.script = async (call, index) => {
      if (index === 0) return engineError(500, "Out of memory");
      if (index === 1) await never.opened;
      return answer(call);
    };
    expect((await scene.chat()).status).toBe(500);

    const caller = new AbortController();
    const hanging = scene.chat({}, { signal: caller.signal }).catch(() => null);
    await poll("the second request", () => scene.engine.calls.length === 2);
    caller.abort();
    await hanging;
    await poll("a free place", async () => (await scene.chat()).status === 200);
    never.open();
  });
});

suite("the size of a prompt", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const chatOf = (length: number) => ({
    messages: [userMessage("x".repeat(length))],
  });

  test("is ceil(characters / 4) against maxInputTokens", async () => {
    const scene = await world.scene({ key: { maxInputTokens: 10 } });
    expect((await scene.chat(chatOf(40))).status).toBe(200);
    await expectOpenAiError(
      await scene.chat(chatOf(41)),
      400,
      "context_length_exceeded",
    );
    expect(scene.engine.calls.length).toBe(1);
  });

  test("is held to the model's context window as well", async () => {
    const scene = await world.scene({ model: { contextWindow: 10 } });
    await expectOpenAiError(
      await scene.chat(chatOf(41)),
      400,
      "context_length_exceeded",
    );
    expect(scene.engine.calls.length).toBe(0);
  });

  test("adds up over messages and content parts", async () => {
    const scene = await world.scene({ key: { maxInputTokens: 10 } });
    const part = { type: "text", text: "x".repeat(15) };
    const messages = [
      { role: "system", content: "x".repeat(15) },
      userMessage([part, part]),
    ];
    await expectOpenAiError(
      await scene.chat({ messages }),
      400,
      "context_length_exceeded",
    );
  });

  test("is estimated in every dialect", async () => {
    const scene = await world.scene({ key: { maxInputTokens: 10 } });
    const text = "x".repeat(80);
    const model = scene.model.id;
    const openAi: [string, JsonObject][] = [
      ["/v1/completions", { model, prompt: text }],
      ["/v1/responses", { model, input: text }],
      ["/v1/responses", { model, input: "Hi", instructions: text }],
      ["/v1/responses", { model, input: [userMessage(text)] }],
    ];
    const anthropic: JsonObject[] = [
      { model, max_tokens: 5, messages: [userMessage(text)] },
      { model, max_tokens: 5, system: text, messages: [userMessage("Hi")] },
    ];
    for (const [path, body] of openAi) {
      await expectOpenAiError(
        await scene.post(path, body),
        400,
        "context_length_exceeded",
      );
    }
    for (const body of anthropic) {
      await expectAnthropicError(await scene.post("/v1/messages", body), 400);
    }
    expect(scene.engine.calls.length).toBe(0);
  });
});

suite("rate limit headers", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const header = (response: Response, name: string) =>
    response.headers.get(`x-ratelimit-${name}`);

  test("count down the minute's requests", async () => {
    const scene = await world.scene({ key: { requestsPerMinute: 2 } });
    await roomInMinute();
    const first = await scene.chat();
    const second = await scene.chat({ stream: true });
    const third = await scene.chat();
    expect(third.status).toBe(429);
    for (const [response, remaining] of [
      [first, "1"],
      [second, "0"],
      [third, "0"],
    ] as const) {
      expect(header(response, "limit-requests")).toBe("2");
      expect(header(response, "remaining-requests")).toBe(remaining);
    }
    expect(header(first, "limit-tokens")).toBeNull();
    expect(header(first, "remaining-tokens")).toBeNull();
  });

  test("tell what is left of the minute's tokens", async () => {
    const scene = await world.scene({ key: { tokensPerMinute: 1000 } });
    await seedUsage(world.db, scene.key.id, "minute", { tokens: 400 });
    const response = await scene.chat({ stream: true });
    expect(header(response, "limit-tokens")).toBe("1000");
    expect(header(response, "remaining-tokens")).toBe("600");
    expect(header(response, "limit-requests")).toBeNull();
  });
});
