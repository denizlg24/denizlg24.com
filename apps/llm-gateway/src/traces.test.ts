import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { scores } from "@repo/llm-core/schema";
import { eq } from "drizzle-orm";
import {
  finalTrace,
  readPayload,
  readSpans,
  readTrace,
  type SeededKey,
} from "./testing/database";
import { engineError } from "./testing/engine";
import {
  createWorld,
  ENGINE_KEY,
  ENGINE_KEY_ENV,
  expectOpenAiError,
  INTERNAL_TOKEN,
  METRICS_TOKEN,
  type Scene,
  suite,
  traceIdOf,
  untilQueued,
  userMessage,
  type World,
} from "./testing/harness";
import { type JsonObject, pick } from "./testing/json";
import { gate, poll } from "./testing/poll";
import { type Answer, answer, TIMINGS } from "./testing/wire";

setDefaultTimeout(20_000);

const UUID = "0b9d4c1e-7f25-4d3a-9d0e-5a8f6c2b1e47";
const FULL: Answer = {
  reasoning: ["Let me ", "think"],
  content: ["The answer ", "is 42"],
  tools: [
    { id: "call_a", name: "get_weather", arguments: ['{"city":', '"Faro"}'] },
    { id: "call_b", name: "get_time", arguments: ["{}"] },
  ],
};
const DIALECTS: [string, JsonObject][] = [
  ["/v1/chat/completions", { messages: [userMessage("Hi")] }],
  ["/v1/completions", { prompt: "Hi" }],
  ["/v1/responses", { input: "Hi" }],
  ["/v1/messages", { max_tokens: 50, messages: [userMessage("Hi")] }],
];

suite("traces", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  /** Reads the response to its end and returns the finished trace. */
  async function traced(response: Response) {
    await response.text();
    return finalTrace(world.db, traceIdOf(response));
  }

  test.each(DIALECTS)("of %s hold the engine's figures", async (path, body) => {
    const scene = await world.scene({
      model: { inputPrice: 2, cachedInputPrice: 0.5, outputPrice: 10 },
    });
    for (const stream of [false, true]) {
      const trace = await traced(
        await scene.post(path, { ...body, model: scene.model.id, stream }),
      );
      expect(trace).toMatchObject({
        keyId: scene.key.id,
        keyName: scene.key.name,
        modelId: scene.model.id,
        modelRevision: 1,
        source: "api",
        status: "ok",
        httpStatus: 200,
        errorType: null,
        errorMessage: null,
        stream,
        promptTokens: 24,
        cachedTokens: 4,
        completionTokens: 7,
        promptMs: 665,
        predictedMs: 420.3,
        draftTokens: 6,
        draftAccepted: 3,
      });
      // 20 fresh at $2, 4 cached at $0.50 and 7 out at $10 per million.
      expect(trace.cost).toBeCloseTo(0.000112, 9);
    }
  });

  test("believe the engine's timings over its usage", async () => {
    const scene = await world.scene();
    const timings = { ...TIMINGS, cache_n: 100, prompt_n: 50, predicted_n: 9 };
    scene.engine.script = (call) => answer(call, { timings });
    for (const stream of [false, true]) {
      expect(await traced(await scene.chat({ stream }))).toMatchObject({
        promptTokens: 150,
        cachedTokens: 100,
        completionTokens: 9,
      });
    }
  });

  test.each(DIALECTS)(
    "of %s fall back to usage without timings",
    async (path, body) => {
      const scene = await world.scene();
      scene.engine.script = (call) => answer(call, { timings: null });
      for (const stream of [false, true]) {
        const response = await scene.post(path, {
          ...body,
          model: scene.model.id,
          stream,
        });
        expect(await traced(response)).toMatchObject({
          status: "ok",
          cachedTokens: 4,
          completionTokens: 7,
          // Anthropic's input_tokens leave the cached ones out.
          promptTokens: 24,
        });
      }
    },
  );

  test("order arrival, queue, first token and end", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = async (call, index) => {
      if (index === 0) await hold.opened;
      return answer(call, FULL);
    };
    const first = scene.chat();
    await poll("the first to run", () => scene.engine.active === 1);
    const arrived = Date.now();
    const second = scene.chat({ stream: true });
    await untilQueued(world.gateway, scene.model.id, 1);
    await Bun.sleep(150);
    hold.open();
    await (await first).text();
    const response = await second;
    const trace = await traced(response);
    expect(Math.abs(trace.startedAt.getTime() - arrived)).toBeLessThan(1000);
    const queued = trace.queueMs ?? -1;
    const token = trace.ttftMs ?? -1;
    const total = trace.durationMs ?? -1;
    expect(queued).toBeGreaterThanOrEqual(140);
    expect(token).toBeGreaterThanOrEqual(queued);
    expect(total).toBeGreaterThanOrEqual(token);
    expect(trace.finishedAt?.getTime() ?? 0).toBeGreaterThanOrEqual(
      trace.startedAt.getTime() + queued,
    );

    const spans = await poll("spans", async () => {
      const rows = await readSpans(world.db, trace.id);
      return rows.length > 0 ? rows : null;
    });
    const names = spans.map((span) => span.name);
    for (const name of ["queue", "prompt", "reasoning", "output"]) {
      expect(names.filter((n) => n === name)).toEqual([name]);
    }
    expect(names.filter((name) => name === "tool_call").length).toBe(2);
    const queue = spans.find((span) => span.name === "queue");
    expect(Math.abs((queue?.durationMs ?? 0) - queued)).toBeLessThanOrEqual(50);
    for (const span of spans) {
      expect(span.offsetMs).toBeGreaterThanOrEqual(0);
      expect(span.durationMs).toBeGreaterThanOrEqual(0);
      // A millisecond or two may be lost to rounding.
      expect(span.offsetMs + span.durationMs).toBeLessThanOrEqual(total + 2);
    }
  });

  test("show up before the request is over", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const pending = scene.chat();
    await poll("the request", () => scene.engine.active === 1);
    const queued = scene.chat();
    await untilQueued(world.gateway, scene.model.id, 1);
    const statuses = async () => {
      const { rows } = await world.db.pool.query<{ status: string }>(
        "SELECT status FROM traces WHERE model_id = $1 ORDER BY started_at",
        [scene.model.id],
      );
      return rows.map((row) => row.status).join();
    };
    await poll(
      "one running and one queued trace",
      async () => (await statuses()) === "running,queued",
    );
    hold.open();
    await Promise.all([pending, queued]);
    await poll("both ok", async () => (await statuses()) === "ok,ok");
  });

  test("record the sampling parameters that were sent", async () => {
    const scene = await world.scene({
      model: { defaultParams: { temperature: 0.2, top_p: 0.8 } },
      key: { maxOutputTokens: 50 },
    });
    const trace = await traced(
      await scene.chat({
        temperature: 0.7,
        max_tokens: 500,
        seed: 1,
        tools: [{ type: "function", function: { name: "f", parameters: {} } }],
      }),
    );
    expect(trace.params).toMatchObject({
      temperature: 0.7,
      top_p: 0.8,
      seed: 1,
      max_tokens: 50,
    });
    expect(trace.params).not.toHaveProperty("messages");
    expect(trace.params).not.toHaveProperty("tools");
  });

  test("record why the model stopped", async () => {
    const scene = await world.scene();
    expect((await traced(await scene.chat())).finishReason).toBe("stop");
    scene.engine.script = (call) => answer(call, FULL);
    const streamed = await traced(await scene.chat({ stream: true }));
    expect(streamed.finishReason).toBe("tool_calls");
  });

  test("record who asked", async () => {
    const scene = await world.scene({ key: { tags: ["home"] } });
    const trace = await traced(
      await scene.chat(
        { metadata: { ticket: "T-1", nested: { a: [1] } } },
        {
          headers: {
            "user-agent": "tester/2.0",
            "cf-connecting-ip": "203.0.113.9",
            "x-tags": "a,b",
          },
        },
      ),
    );
    expect(trace.userAgent).toBe("tester/2.0");
    expect(trace.clientIp).toBe("203.0.113.9");
    expect([...trace.tags].sort()).toEqual(["a", "b", "home"]);
    expect(trace.metadata).toEqual({ ticket: "T-1", nested: { a: [1] } });
  });

  test("leave out metadata that is not an object", async () => {
    const scene = await world.scene();
    for (const metadata of ["text", 7, ["a"]]) {
      const trace = await traced(await scene.chat({ metadata }));
      expect([trace.status, trace.metadata]).toEqual(["ok", null]);
    }
  });

  test("find the session wherever the client put it", async () => {
    const scene = await world.scene();
    const model = scene.model.id;
    const session = async (
      path: string,
      fields: JsonObject,
      headers: Record<string, string> = {},
    ) => {
      const response = await scene.post(
        path,
        { model, ...fields },
        { headers },
      );
      return (await traced(response)).sessionId;
    };
    const chat = "/v1/chat/completions";
    const messages = [userMessage("Hi")];
    const claude = (user_id: string) => ({
      max_tokens: 5,
      messages,
      metadata: { user_id },
    });

    expect(await session(chat, { messages })).toBeNull();
    expect(
      await session(chat, { messages }, { "x-session-id": "header" }),
    ).toBe("header");
    const inBody = { messages, metadata: { session_id: "body" } };
    expect(await session(chat, inBody)).toBe("body");
    expect(await session(chat, inBody, { "x-session-id": "header" })).toBe(
      "header",
    );
    const input = { input: "Hi" };
    expect(
      await session("/v1/responses", input, { session_id: "codex-1" }),
    ).toBe("codex-1");
    expect(
      await session("/v1/responses", { ...input, prompt_cache_key: "codex-2" }),
    ).toBe("codex-2");
    expect(
      await session(
        "/v1/messages",
        claude(`user_4f1c_account__session_${UUID}`),
      ),
    ).toBe(UUID);
    expect(
      await session(
        "/v1/messages",
        claude(JSON.stringify({ device_id: "d", session_id: UUID })),
      ),
    ).toBe(UUID);
    expect(await session("/v1/messages", claude("just-a-user"))).toBeNull();
  });

  test("find the user wherever the client put them", async () => {
    const scene = await world.scene();
    const cases: [JsonObject, Record<string, string>][] = [
      [{}, { "x-user-id": "ada" }],
      [{ user: "ada" }, {}],
      [{ metadata: { user_id: "ada" } }, {}],
    ];
    for (const [fields, headers] of cases) {
      const trace = await traced(await scene.chat(fields, { headers }));
      expect(trace.userId).toBe("ada");
    }
  });

  test.each(DIALECTS)(
    "of %s assemble the output from the stream",
    async (path, body) => {
      const scene = await world.scene();
      const plain = path === "/v1/completions";
      scene.engine.script = (call) => answer(call, FULL);
      for (const stream of [false, true]) {
        const request = { ...body, model: scene.model.id, stream };
        const trace = await traced(await scene.post(path, request));
        const payload = await readPayload(world.db, trace.id);
        expect(payload?.request).toEqual(request);
        expect(payload?.outputText).toBe("The answer is 42");
        expect(payload?.response).not.toBeNull();
        expect(JSON.stringify(payload?.response)).toContain("The answer is 42");
        expect(trace.outputPreview).toBe("The answer is 42");
        expect(trace.inputPreview).toContain("Hi");
        if (plain) continue;
        expect(payload?.reasoningText).toBe("Let me think");
        expect(
          payload?.toolCalls.map((call) => [call.name, call.arguments]),
        ).toEqual([
          ["get_weather", expect.stringMatching(/^\{"city": ?"Faro"\}$/)],
          ["get_time", "{}"],
        ]);
        expect([...trace.toolNames].sort()).toEqual([
          "get_time",
          "get_weather",
        ]);
      }
    },
  );

  test("keep the body as sent, not as rewritten", async () => {
    const scene = await world.scene({
      model: { aliases: ["alias"], defaultParams: { temperature: 0.2 } },
      key: { maxOutputTokens: 10 },
    });
    const request = {
      model: "alias",
      messages: [userMessage("Hi")],
      max_tokens: 500,
      stream: true,
    };
    const trace = await traced(
      await scene.post("/v1/chat/completions", request),
    );
    const payload = await readPayload(world.db, trace.id);
    expect(payload?.request).toEqual(request);
    expect(
      pick(payload?.response ?? null, "choices", 0, "message", "content"),
    ).toBe("Hello world");
  });

  test("cut the previews at 300 characters", async () => {
    const scene = await world.scene();
    const long = "abcdefghij".repeat(100);
    scene.engine.script = (call) => answer(call, { content: [long] });
    const trace = await traced(
      await scene.chat({ messages: [userMessage(long)] }),
    );
    expect(trace.outputPreview).toBe(long.slice(0, 300));
    expect(trace.inputPreview.length).toBe(300);
    expect((await readPayload(world.db, trace.id))?.outputText).toBe(long);
  });

  test("survive characters Postgres refuses", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) =>
      answer(call, {
        content: ["out\u0000put"],
        reasoning: ["think\u0000ing"],
        tools: [{ id: "c", name: "f", arguments: ['{"a":"\\u0000"}'] }],
      });
    for (const stream of [false, true]) {
      const response = await scene.chat({
        stream,
        user: "us\u0000er",
        metadata: { "ke\u0000y": "val\u0000ue" },
        messages: [userMessage("in\u0000put \\u0000 kept")],
      });
      const text = await response.text();
      // The caller gets what the engine said, untouched.
      expect(text).toContain("out\\u0000put");
      const trace = await finalTrace(world.db, traceIdOf(response));
      expect(trace.status).toBe("ok");
      expect(trace.userId).toBe("user");
      expect(trace.metadata).toEqual({ key: "value" });
      const payload = await readPayload(world.db, trace.id);
      expect(payload?.outputText).toBe("output");
      expect(payload?.reasoningText).toBe("thinking");
      expect(pick(payload?.request, "messages", 0, "content")).toBe(
        "input \\u0000 kept",
      );
    }
  });

  test("reach their final state with half an emoji in the text", async () => {
    const scene = await world.scene();
    const half = "\ud83d";
    scene.engine.script = (call) => answer(call, { content: [`a${half}b`] });
    for (const stream of [false, true]) {
      const response = await scene.chat({
        stream,
        messages: [userMessage(`x${half}y`)],
        metadata: { note: half },
      });
      expect(response.status).toBe(200);
      expect((await traced(response)).status).toBe("ok");
    }
    const long = `${"x".repeat(299)}👩‍🚀 and more`;
    const cut = await scene.chat({ messages: [userMessage(long)] });
    expect((await traced(cut)).status).toBe("ok");
  });

  test("of a metadata-only key hold nothing that was said", async () => {
    const scene = await world.scene({ key: { capture: "metadata" } });
    const secret = "xylophone";
    scene.engine.script = (call, index) =>
      index === 4
        ? engineError(500, "Broken")
        : answer(call, {
            content: [`says ${secret}`],
            reasoning: [`thinks ${secret}`],
            tools: [
              { id: "c", name: "lookup", arguments: [`{"q":"${secret}"}`] },
            ],
          });
    const messages = [userMessage(`asks ${secret}`)];
    const model = scene.model.id;
    const responses = [
      await scene.chat({ messages }),
      await scene.chat({ messages, stream: true }),
      await scene.post("/v1/responses", { model, input: `asks ${secret}` }),
      await scene.post("/v1/messages", {
        model,
        max_tokens: 5,
        stream: true,
        messages,
      }),
      await scene.chat({ messages }),
    ];
    for (const [index, response] of responses.entries()) {
      const trace = await traced(response);
      expect(trace.status).toBe(index === 4 ? "error" : "ok");
      expect([trace.inputPreview, trace.outputPreview]).toEqual(["", ""]);
      if (index < 4) {
        expect(trace.completionTokens).toBe(7);
        expect(trace.toolNames).toEqual(["lookup"]);
      }
      const spans = await readSpans(world.db, trace.id);
      expect(JSON.stringify([trace, spans])).not.toContain(secret);
      expect(await readPayload(world.db, trace.id)).toBeNull();
    }
  });

  test("never contain a credential", async () => {
    const scene = await world.scene({
      model: { upstreamKeyEnv: ENGINE_KEY_ENV },
    });
    scene.engine.script = (call, index) =>
      index === 1 ? engineError(401, "Invalid API Key") : answer(call);
    const answers = [
      await scene.chat(),
      await scene.chat(),
      await scene.chat({ stream: true }),
    ];
    for (const response of answers) {
      const all = `${JSON.stringify([...response.headers])}${await response.clone().text()}`;
      expect(all).not.toContain(ENGINE_KEY);
      expect(all).not.toContain(scene.model.upstreamUrl);
      await traced(response);
    }
    const { rows } = await world.db.pool.query<{ row: string }>(
      `SELECT traces::text AS row FROM traces
       UNION ALL SELECT trace_payloads::text FROM trace_payloads
       UNION ALL SELECT spans::text FROM spans`,
    );
    const stored = rows.map((row) => row.row).join("\n");
    for (const secret of [
      ENGINE_KEY,
      scene.key.secret,
      INTERNAL_TOKEN,
      METRICS_TOKEN,
    ]) {
      expect(stored).not.toContain(secret);
    }
  });

  test("outlive the key that made them", async () => {
    const scene = await world.scene();
    const trace = await traced(await scene.chat());
    await world.db.pool.query("DELETE FROM api_keys WHERE id = $1", [
      scene.key.id,
    ]);
    const kept = await readTrace(world.db, trace.id);
    expect([kept?.keyId, kept?.keyName]).toEqual([null, scene.key.name]);
  });

  test("are all finished by now", async () => {
    await poll("every trace to be final", async () => {
      const { rows } = await world.db.pool.query(
        "SELECT id FROM traces WHERE status IN ('queued', 'running') OR finished_at IS NULL",
      );
      return rows.length === 0;
    });
  });
});

suite("scores", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const score = (
    scene: Scene,
    traceId: string,
    body: JsonObject,
    key?: SeededKey,
  ) => scene.post(`/v1/traces/${traceId}/scores`, body, { key });
  const stored = (traceId: string) =>
    world.db.orm.select().from(scores).where(eq(scores.traceId, traceId));

  test("are kept once per name, the last one winning", async () => {
    const scene = await world.scene();
    const id = traceIdOf(await scene.chat());
    await finalTrace(world.db, id);
    const first = await score(scene, id, { name: "quality", value: 0.5 });
    const second = await score(scene, id, {
      name: "quality",
      value: 1,
      comment: "Better",
    });
    const other = await score(scene, id, { name: "speed", value: -3 });
    expect([first.ok, second.ok, other.ok]).toEqual([true, true, true]);
    const rows = await stored(id);
    expect(
      rows
        .map((row) => [row.name, row.value, row.comment, row.source])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ["quality", 1, "Better", "api"],
      ["speed", -3, null, "api"],
    ]);
  });

  test("leave a human's score of the same name alone", async () => {
    const scene = await world.scene();
    const id = traceIdOf(await scene.chat());
    await finalTrace(world.db, id);
    await world.db.orm
      .insert(scores)
      .values({ traceId: id, name: "quality", value: 0, source: "human" });
    expect((await score(scene, id, { name: "quality", value: 1 })).ok).toBe(
      true,
    );
    const rows = await stored(id);
    expect(rows.map((row) => [row.source, row.value]).sort()).toEqual([
      ["api", 1],
      ["human", 0],
    ]);
  });

  test("cannot reach another key's trace, or learn it exists", async () => {
    const scene = await world.scene();
    const stranger = await scene.addKey();
    const id = traceIdOf(await scene.chat());
    await finalTrace(world.db, id);
    const missing = `tr_${"0".repeat(24)}`;
    const body = { name: "quality", value: 1 };
    const answers = [];
    for (const target of [id, missing]) {
      const response = await score(scene, target, body, stranger);
      expect(response.status).toBe(404);
      answers.push((await response.text()).replaceAll(target, "<id>"));
    }
    expect(answers[0]).toBe(answers[1]);
    expect(answers[0]).not.toContain(scene.key.name);
    expect(await stored(id)).toEqual([]);
  });

  test("cannot reach a playground trace", async () => {
    const scene = await world.scene();
    const response = await world.gateway.internal("/internal/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: scene.model.id,
        messages: [userMessage("Hi")],
      }),
    });
    const id = traceIdOf(response);
    await finalTrace(world.db, id);
    const refused = await score(scene, id, { name: "quality", value: 1 });
    expect(refused.status).toBe(404);
  });

  test("must fit the contract", async () => {
    const scene = await world.scene();
    const id = traceIdOf(await scene.chat());
    await finalTrace(world.db, id);
    const bad: JsonObject[] = [
      {},
      { name: "quality" },
      { name: "Not A Slug", value: 1 },
      { name: "quality", value: "1" },
      { name: "quality", value: null },
      { name: "quality", value: 1_000_001 },
    ];
    for (const body of bad) {
      expect((await score(scene, id, body)).status).toBe(400);
    }
    expect(await stored(id)).toEqual([]);
    await expectOpenAiError(
      await scene.post(
        `/v1/traces/${id}/scores`,
        { name: "quality", value: 1 },
        { key: null },
      ),
      401,
      "invalid_api_key",
    );
  });
});
