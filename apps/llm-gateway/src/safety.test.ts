import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { generateKey } from "@repo/llm-core/keys";
import {
  apiKeys,
  datasetItems,
  datasets,
  evalResults,
  evalRuns,
} from "@repo/llm-core/schema";
import { eq } from "drizzle-orm";
import {
  finalTrace,
  finalTracesOf,
  readPayload,
  roomInMinute,
  type SeededKey,
  unique,
} from "./testing/database";
import { type Script, send, sse, wait } from "./testing/engine";
import {
  bodyOf,
  createWorld,
  expectAnthropicError,
  expectOpenAiError,
  type Scene,
  suite,
  traceIdOf,
  untilQueued,
  userMessage,
  type World,
} from "./testing/harness";
import { type JsonObject, pick } from "./testing/json";
import { type Gate, gate, poll } from "./testing/poll";
import { SseReader } from "./testing/sse";
import { type Answer, answer, streamEvents } from "./testing/wire";

setDefaultTimeout(10_000);

const CHAT = "/v1/chat/completions";

const revoke = async (world: World, key: SeededKey) => {
  await world.db.orm
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(eq(apiKeys.id, key.id));
  await world.gateway.reload();
};

/** A chat request whose body stops half-way until the gate opens. */
function slowUpload(scene: Scene, size: number, rest: Gate) {
  const text = JSON.stringify({
    model: scene.model.id,
    messages: [userMessage("x".repeat(size))],
  });
  const bytes = new TextEncoder().encode(text);
  return fetch(`${scene.url}${CHAT}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${scene.key.secret}`,
      "content-type": "application/json",
    },
    body: new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(bytes.slice(0, -10));
        await rest.opened;
        controller.enqueue(bytes.slice(-10));
        controller.close();
      },
    }),
  });
}

suite("callers that stop reading", () => {
  const STALL_MS = 400;
  let world: World;
  beforeAll(async () => {
    world = await createWorld({ safety: { readerStallMs: STALL_MS } });
  });
  afterAll(() => world?.close());

  test("are taken for gone and give their place back", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = (call, index) => {
      if (index > 0) return answer(call);
      const events = streamEvents(call, {
        content: Array(300).fill("x".repeat(10_000)),
      });
      return sse([
        ...events.slice(0, -3).map((event) => send(event)),
        wait(never.opened),
      ]);
    };
    // Called directly: an HTTP client would read ahead into its own buffers.
    const response = await world.gateway.gateway.fetch(
      new Request(`http://gateway${CHAT}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${scene.key.secret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: scene.model.id,
          stream: true,
          messages: [userMessage("Hi")],
        }),
      }),
    );
    await poll(
      "the engine to be told",
      () => scene.engine.calls[0]?.disconnected,
    );
    expect((await finalTrace(world.db, traceIdOf(response))).status).toBe(
      "cancelled",
    );
    expect((await scene.chat()).status).toBe(200);
    never.open();
  });

  test("are not confused with callers of a quiet engine", async () => {
    const scene = await world.scene();
    scene.engine.script = async (call) => {
      await Bun.sleep(STALL_MS * 2);
      const events = streamEvents(call);
      return sse([
        send(events.slice(0, 2).join("")),
        wait(Bun.sleep(STALL_MS * 2)),
        send(events.slice(2).join("")),
      ]);
    };
    const response = await scene.chat({ stream: true });
    const reader = new SseReader(response);
    await reader.finish();
    expect(reader.events.at(-1)?.data).toBe("[DONE]");
    expect((await finalTrace(world.db, traceIdOf(response))).status).toBe("ok");
  });
});

suite("engines that hang", () => {
  const LIMIT_MS = 600;
  let world: World;
  let lively: World;
  beforeAll(async () => {
    const safety = { firstByteMs: LIMIT_MS, silenceMs: LIMIT_MS };
    world = await createWorld({ safety });
    lively = await createWorld({ safety, keepaliveMs: 50 });
  });
  afterAll(async () => {
    await world?.close();
    await lively?.close();
  });

  const hangOnce =
    (never: Gate): Script =>
    async (call, index) => {
      if (index === 0) await never.opened;
      return answer(call);
    };

  test("before the first byte are given up with a 504", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = hangOnce(never);
    const response = await scene.chat();
    const id = traceIdOf(response);
    await expectOpenAiError(response, 504, "upstream_timeout");
    await poll(
      "the engine to be told",
      () => scene.engine.calls[0]?.disconnected,
    );
    expect(await finalTrace(world.db, id)).toMatchObject({
      status: "error",
      httpStatus: 504,
      errorType: "upstream_timeout",
    });
    expect((await scene.chat()).status).toBe(200);
    never.open();
  });

  test("are an error event once the stream is open", async () => {
    const scene = await lively.scene();
    const never = gate();
    scene.engine.script = hangOnce(never);
    const response = await scene.chat({ stream: true });
    expect(response.status).toBe(200);
    const reader = new SseReader(response);
    await reader.finish();
    expect(
      reader.payloads.map((payload) => pick(payload, "error", "code")),
    ).toContain("upstream_timeout");
    never.open();
  });

  test("in the middle of the output are given up as well", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = (call, index) =>
      index > 0
        ? answer(call)
        : sse([
            send(streamEvents(call).slice(0, 2).join("")),
            wait(never.opened),
          ]);
    const response = await scene.chat({ stream: true });
    const reader = new SseReader(response);
    await reader.finish();
    expect(
      reader.payloads.map((payload) => pick(payload, "error", "code")),
    ).toContain("upstream_timeout");
    expect(await finalTrace(world.db, traceIdOf(response))).toMatchObject({
      status: "error",
      errorType: "upstream_timeout",
    });
    expect((await scene.chat()).status).toBe(200);
    never.open();
  });

  test("are told from slow ones, and from waiting in the queue", async () => {
    const scene = await world.scene();
    scene.engine.script = (call, index) => {
      if (index > 0) return answer(call);
      const events = streamEvents(call, { content: Array(6).fill("word ") });
      return sse(
        events.flatMap((event, i) => [
          wait(Bun.sleep((i * LIMIT_MS) / 4)),
          send(event),
        ]),
      );
    };
    // Runs for well over the limit, but never goes quiet for that long.
    const slow = scene.chat({ stream: true });
    await poll("the slow one to run", () => scene.engine.active === 1);
    const queued = scene.chat();
    const reader = new SseReader(await slow);
    await reader.finish();
    expect(reader.events.at(-1)?.data).toBe("[DONE]");
    expect((await queued).status).toBe(200);
    for (const trace of await finalTracesOf(world.db, scene.key.id, 2)) {
      expect(trace.status).toBe("ok");
    }
  });
});

suite("silence", () => {
  const SILENCE_MS = 400;
  let world: World;
  beforeAll(async () => {
    world = await createWorld({
      safety: { silenceMs: SILENCE_MS, firstByteMs: 30_000 },
    });
  });
  afterAll(() => world?.close());

  const TOOL: Answer = {
    content: [],
    tools: [{ id: "call_a", name: "f", arguments: ['{"a":', "1}"] }],
  };
  const cases: [string, string, JsonObject, string][] = [
    [
      "a chat role",
      CHAT,
      { messages: [userMessage("Hi")] },
      '"role":"assistant"',
    ],
    [
      "response.created",
      "/v1/responses",
      { input: "Hi" },
      "event: response.in_progress",
    ],
    [
      "message_start",
      "/v1/messages",
      { max_tokens: 5, messages: [userMessage("Hi")] },
      "event: message_start",
    ],
  ];

  test.each(cases)(
    "after %s alone is a long prompt, not a hang",
    async (_, path, body, last) => {
      const scene = await world.scene();
      scene.engine.script = (call) => {
        const events = streamEvents(call);
        const cut = events.findIndex((event) => event.includes(last)) + 1;
        return sse([
          send(events.slice(0, cut).join("")),
          wait(Bun.sleep(SILENCE_MS * 4)),
          send(events.slice(cut).join("")),
        ]);
      };
      const response = await scene.post(path, {
        ...body,
        model: scene.model.id,
        stream: true,
      });
      const text = await response.text();
      expect(text).toContain(" world");
      expect(text).not.toContain("upstream_timeout");
      expect((await finalTrace(world.db, traceIdOf(response))).status).toBe(
        "ok",
      );
    },
  );

  test.each([
    ["content", {}, "Hello"],
    ["reasoning", { reasoning: ["Hmm"] }, "Hmm"],
    ["a tool call", TOOL, '"name":"f"'],
  ] satisfies [string, Answer, string][])(
    "after %s is a hang",
    async (_, reply, first) => {
      const scene = await world.scene();
      const never = gate();
      scene.engine.script = (call) => {
        const events = streamEvents(call, reply);
        const cut = events.findIndex((event) => event.includes(first)) + 1;
        return sse([send(events.slice(0, cut).join("")), wait(never.opened)]);
      };
      const response = await scene.chat({ stream: true });
      const reader = new SseReader(response);
      await reader.finish();
      expect(
        reader.payloads.map((payload) => pick(payload, "error", "code")),
      ).toContain("upstream_timeout");
      await poll(
        "the engine to be told",
        () => scene.engine.calls[0]?.disconnected,
      );
      expect(await finalTrace(world.db, traceIdOf(response))).toMatchObject({
        status: "error",
        errorType: "upstream_timeout",
      });
      never.open();
    },
  );
});

suite("ways around the limits", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const DIALECTS: [string, JsonObject][] = [
    [CHAT, { messages: [userMessage("Hi")] }],
    ["/v1/completions", { prompt: "Hi" }],
    ["/v1/responses", { input: "Hi" }],
  ];

  test.each(DIALECTS)(
    "%s caps the output under every name",
    async (path, body) => {
      const scene = await world.scene({ key: { maxOutputTokens: 50 } });
      const names = [
        "max_tokens",
        "max_completion_tokens",
        "max_output_tokens",
        "n_predict",
      ];
      for (const fields of [
        ...names.map((name) => ({ [name]: 500 })),
        ...names.map((name) => ({ [name]: -1 })),
        Object.fromEntries(names.map((name) => [name, 500])),
      ]) {
        const calls = scene.engine.calls.length;
        const response = await scene.post(path, {
          ...body,
          model: scene.model.id,
          ...fields,
        });
        // Refusing a nonsensical limit is as good as capping it.
        if (response.status === 400) {
          expect(scene.engine.calls.length).toBe(calls);
          continue;
        }
        expect(response.status).toBe(200);
        const sent = names.flatMap(
          (name) => scene.engine.calls.at(-1)?.body[name] ?? [],
        );
        expect(sent.length).toBeGreaterThan(0);
        for (const value of sent) {
          expect(value).toBeNumber();
          expect(Number(value)).toBeGreaterThan(0);
          expect(Number(value)).toBeLessThanOrEqual(50);
        }
      }
    },
  );

  test("refuse several answers or prompts in one request", async () => {
    const scene = await world.scene();
    const model = scene.model.id;
    const chat = { model, messages: [userMessage("Hi")] };
    const refused: [string, JsonObject][] = [
      [CHAT, { ...chat, n: 2 }],
      ["/v1/completions", { model, prompt: "Hi", n: 2 }],
      ["/v1/completions", { model, prompt: "Hi", best_of: 2 }],
      ["/v1/completions", { model, prompt: ["One", "Two"] }],
      [
        "/v1/completions",
        {
          model,
          prompt: [
            [1, 2],
            [3, 4],
          ],
        },
      ],
    ];
    for (const [path, body] of refused) {
      await expectOpenAiError(
        await scene.post(path, body),
        400,
        "unsupported_parameter",
      );
    }
    expect(scene.engine.calls.length).toBe(0);
    const allowed: [string, JsonObject][] = [
      [CHAT, { ...chat, n: 1 }],
      ["/v1/completions", { model, prompt: "Hi", n: 1, best_of: 1 }],
      ["/v1/completions", { model, prompt: [1, 2, 3] }],
    ];
    for (const [path, body] of allowed) {
      expect((await scene.post(path, body)).status).toBe(200);
    }
  });

  test("cap the log-probabilities at 20", async () => {
    const scene = await world.scene();
    const sent = async (path: string, body: JsonObject) => {
      const response = await scene.post(path, {
        model: scene.model.id,
        ...body,
      });
      expect(response.status).toBe(200);
      return scene.engine.calls.at(-1)?.body;
    };
    const messages = [userMessage("Hi")];
    expect(
      await sent(CHAT, { messages, logprobs: true, top_logprobs: 500 }),
    ).toMatchObject({ logprobs: true, top_logprobs: 20 });
    expect(
      await sent(CHAT, { messages, logprobs: true, top_logprobs: 5 }),
    ).toMatchObject({ top_logprobs: 5 });
    expect(await sent(CHAT, { messages, n_probs: 500 })).toMatchObject({
      n_probs: 20,
    });
    expect(
      await sent("/v1/completions", { prompt: "Hi", logprobs: 500 }),
    ).toMatchObject({ logprobs: 20 });
  });

  test("count everything the model reads as input", async () => {
    const scene = await world.scene({ key: { maxInputTokens: 10 } });
    const model = scene.model.id;
    const long = "x".repeat(200);
    const short = [userMessage("Hi")];
    const schema = {
      type: "object",
      properties: { a: { type: "string", description: long } },
    };
    const openAi: [string, JsonObject][] = [
      [CHAT, { messages: [{ role: "user", text: "Hi", content: long }] }],
      [
        CHAT,
        {
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: long, content: "Hi" }],
            },
          ],
        },
      ],
      [
        CHAT,
        {
          messages: short,
          tools: [
            { type: "function", function: { name: "f", description: long } },
          ],
        },
      ],
      [
        CHAT,
        {
          messages: short,
          response_format: {
            type: "json_schema",
            json_schema: { name: "s", schema },
          },
        },
      ],
      ["/v1/completions", { prompt: Array.from({ length: 11 }, (_, i) => i) }],
      [
        "/v1/responses",
        {
          input: "Hi",
          tools: [{ type: "function", name: "f", parameters: schema }],
        },
      ],
      [
        "/v1/responses",
        {
          input: "Hi",
          text: { format: { type: "json_schema", name: "s", schema } },
        },
      ],
    ];
    for (const [path, body] of openAi) {
      await expectOpenAiError(
        await scene.post(path, { ...body, model }),
        400,
        "context_length_exceeded",
      );
    }
    const anthropic: JsonObject[] = [
      { messages: short, system: [{ type: "text", text: long }] },
      {
        messages: short,
        tools: [{ name: "f", description: long, input_schema: {} }],
      },
      {
        messages: [
          userMessage([
            {
              type: "tool_result",
              tool_use_id: "t",
              content: [{ type: "text", text: long }],
            },
          ]),
        ],
      },
    ];
    for (const body of anthropic) {
      await expectAnthropicError(
        await scene.post("/v1/messages", { ...body, model, max_tokens: 5 }),
        400,
      );
    }
    expect(scene.engine.calls.length).toBe(0);
    const ten = Array.from({ length: 10 }, (_, i) => i);
    expect(
      (await scene.post("/v1/completions", { model, prompt: ten })).status,
    ).toBe(200);
  });

  test("do not include a key revoked while its request waits", async () => {
    const scene = await world.scene();
    const doomed = await scene.addKey();
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const running = scene.chat();
    await poll("the first to run", () => scene.engine.active === 1);
    const waiting = scene.chat({}, { key: doomed });
    await untilQueued(world.gateway, scene.model.id, 1);
    await revoke(world, doomed);
    hold.open();
    const refused = await waiting;
    await expectOpenAiError(refused, 401, "invalid_api_key");
    expect((await running).status).toBe(200);
    expect(scene.engine.calls.length).toBe(1);
    const [trace] = await finalTracesOf(world.db, doomed.id, 1);
    expect(trace?.status).toBe("rejected");
  });

  test("do not include a key revoked during a slow upload", async () => {
    const scene = await world.scene();
    const rest = gate();
    const pending = slowUpload(scene, 1000, rest);
    // Long enough for the headers and the first part to arrive.
    await Bun.sleep(100);
    await revoke(world, scene.key);
    rest.open();
    await expectOpenAiError(await pending, 401, "invalid_api_key");
    expect(scene.engine.calls.length).toBe(0);
  });

  test("do not include an upload still on its way", async () => {
    const scene = await world.scene({ key: { requestsPerDay: 1 } });
    const rest = gate();
    const pending = slowUpload(scene, 1000, rest);
    await Bun.sleep(100);
    await expectOpenAiError(await scene.chat(), 429, "rate_limit_exceeded");
    rest.open();
    expect((await pending).status).toBe(200);
  });

  test("cut what identifies a caller to size", async () => {
    const scene = await world.scene();
    const long = "abcdefghij".repeat(50);
    const response = await scene.chat(
      { metadata: { blob: "x".repeat(17_000) } },
      {
        headers: {
          "x-session-id": long,
          "x-user-id": long,
          "user-agent": long,
          "x-tags": Array.from({ length: 30 }, (_, i) =>
            `${i}-${long}`.slice(0, 60),
          ).join(),
        },
      },
    );
    expect(response.status).toBe(200);
    const trace = await finalTrace(world.db, traceIdOf(response));
    expect(trace.sessionId).toBe(long.slice(0, 200));
    expect(trace.userId).toBe(long.slice(0, 200));
    expect(trace.userAgent).toBe(long.slice(0, 300));
    expect(trace.tags.length).toBe(20);
    for (const tag of trace.tags) expect(tag.length).toBe(40);
    expect(trace.metadata).toBeNull();
  });

  test("keep no payload of a rejected request", async () => {
    const scene = await world.scene({ key: { maxInputTokens: 10 } });
    const response = await scene.chat({
      messages: [userMessage("too long ".repeat(50))],
    });
    expect(response.status).toBe(400);
    const trace = await finalTrace(world.db, traceIdOf(response));
    expect(trace.status).toBe("rejected");
    expect(trace.inputPreview).toContain("too long");
    expect(await readPayload(world.db, trace.id)).toBeNull();
  });
});

suite("large and slow bodies", () => {
  const BUDGET = 1_000_000;
  const STORED = 10_000;
  let world: World;
  beforeAll(async () => {
    world = await createWorld({
      safety: {
        bodyBudgetBytes: BUDGET,
        bodyReadMs: 1500,
        maxStoredPayloadBytes: STORED,
      },
    });
  });
  afterAll(() => world?.close());

  test("share one budget, and give it back", async () => {
    const scene = await world.scene({
      model: { contextWindow: 10_000_000, concurrency: 4 },
    });
    const big = { messages: [userMessage("x".repeat(600_000))] };
    expect((await scene.chat(big)).status).toBe(200);
    // Either fits alone; whichever arrives second does not fit beside the other.
    const rest = gate();
    const uploads = [1, 2].map(() => slowUpload(scene, 600_000, rest));
    const refused = await Promise.race(uploads);
    await expectOpenAiError(refused.clone(), 503, "overloaded");
    expect(refused.headers.get("retry-after")).toMatch(/^\d+$/);
    rest.open();
    const statuses = (await Promise.all(uploads)).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 503]);
    expect((await scene.chat(big)).status).toBe(200);
  });

  test("are a 408 when they do not arrive", async () => {
    const scene = await world.scene();
    const rest = gate();
    const response = await slowUpload(scene, 1000, rest);
    expect(response.status).toBe(408);
    expect(pick(await bodyOf(response), "error", "message")).toBeString();
    expect(scene.engine.calls.length).toBe(0);
    rest.open();
  });

  test("are stored with reasoning and tool calls cut as well", async () => {
    const scene = await world.scene();
    const long = "0123456789".repeat(5000);
    scene.engine.script = (call) =>
      answer(call, {
        content: ["Short"],
        reasoning: [long],
        tools: [{ id: "call_a", name: "f", arguments: [`{"a":"${long}"}`] }],
      });
    const response = await scene.chat({ stream: true });
    await response.text();
    const id = traceIdOf(response);
    expect(await finalTrace(world.db, id)).toMatchObject({
      status: "ok",
      toolNames: ["f"],
    });
    const payload = await readPayload(world.db, id);
    expect(payload?.response).toEqual({
      truncated: true,
      bytes: expect.any(Number),
    });
    expect(payload?.outputText).toBe("Short");
    const kept = payload?.reasoningText ?? "";
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThanOrEqual(STORED);
    expect(long.startsWith(kept)).toBe(true);
    expect(payload?.toolCalls.map((call) => call.name)).toEqual(["f"]);
    expect(payload?.toolCalls[0]?.arguments.length).toBeLessThanOrEqual(STORED);
  });

  test("are stored cut, and answered whole", async () => {
    const scene = await world.scene();
    const long = "0123456789".repeat(5000);
    scene.engine.script = (call) => answer(call, { content: [long] });
    for (const stream of [false, true]) {
      const response = await scene.chat({
        stream,
        messages: [userMessage(long)],
      });
      expect(await response.text()).toContain(long);
      const id = traceIdOf(response);
      expect((await finalTrace(world.db, id)).status).toBe("ok");
      const payload = await readPayload(world.db, id);
      const stub = { truncated: true, bytes: expect.any(Number) };
      expect(payload?.request).toEqual(stub);
      expect(payload?.response).toEqual(stub);
      const kept = payload?.outputText ?? "";
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.length).toBeLessThanOrEqual(STORED);
      expect(long.startsWith(kept)).toBe(true);
    }
  });
});

suite("guessing keys", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test("is slowed for one address, not for its good key", async () => {
    const scene = await world.scene();
    const ask = (secret: string, ip: string) =>
      world.gateway.gateway.fetch(
        new Request(`http://gateway${CHAT}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${secret}`,
            "content-type": "application/json",
            "cf-connecting-ip": ip,
          },
          body: JSON.stringify({
            model: scene.model.id,
            messages: [userMessage("Hi")],
          }),
        }),
        { ip },
      );
    const [bad, other] = ["203.0.113.7", "203.0.113.8"];
    await roomInMinute();
    expect((await ask(scene.key.secret, bad)).status).toBe(200);
    for (let i = 0; i < 30; i += 1) {
      const response = await ask(generateKey().secret, bad);
      expect(response.status).toBe(401);
    }
    await ask(generateKey().secret, bad);
    expect((await ask(generateKey().secret, bad)).status).toBe(429);
    expect((await ask(scene.key.secret, bad)).status).toBe(200);
    expect((await ask(generateKey().secret, other)).status).toBe(401);
  });
});

suite("a scorer's runaway pattern", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld({ background: true });
  });
  afterAll(() => world?.close());

  test("fails its item while the gateway keeps serving", async () => {
    const scene = await world.scene();
    // Backtracks for seconds, not for ever, should nothing stop it.
    const trap = "a".repeat(750);
    scene.engine.script = (call) => answer(call, { content: [trap] });
    const [dataset] = await world.db.orm
      .insert(datasets)
      .values({ name: unique("dataset") })
      .returning();
    const datasetId = dataset?.id ?? expect.unreachable();
    await world.db.orm.insert(datasetItems).values({
      datasetId,
      messages: [{ role: "user", content: "Hi" }],
    });
    const [run] = await world.db.orm
      .insert(evalRuns)
      .values({
        name: "Trap",
        datasetId,
        modelId: scene.model.id,
        scorers: [{ kind: "regex", pattern: "a*a*a*b" }],
        total: 1,
      })
      .returning();
    const id = run?.id ?? expect.unreachable();
    await world.gateway.internal(`/internal/eval-runs/${id}/wake`, {
      method: "POST",
    });
    let slowest = 0;
    await poll(
      "the run to finish",
      async () => {
        const start = performance.now();
        await fetch(`${world.gateway.url}/healthz`);
        slowest = Math.max(slowest, performance.now() - start);
        const [row] = await world.db.orm
          .select()
          .from(evalRuns)
          .where(eq(evalRuns.id, id));
        return row?.status === "completed";
      },
      15_000,
    );
    expect(slowest).toBeLessThan(900);
    const [result] = await world.db.orm
      .select()
      .from(evalResults)
      .where(eq(evalResults.runId, id));
    expect(result?.error).toBeTruthy();
    expect(result?.scores).toEqual({});
  });
});
