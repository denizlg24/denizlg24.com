import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { traces } from "@repo/llm-core/schema";
import { eq } from "drizzle-orm";
import { finalTrace } from "./testing/database";
import { engineError } from "./testing/engine";
import {
  bodyOf,
  CONSOLE_URL,
  createWorld,
  expectAnthropicError,
  expectOpenAiError,
  type Scene,
  suite,
  traceIdOf,
  userMessage,
  type World,
} from "./testing/harness";
import { type JsonObject, parseJson, pick } from "./testing/json";
import { parseEvents, SseReader } from "./testing/sse";
import { type Answer, answer, streamEvents } from "./testing/wire";

setDefaultTimeout(20_000);

const MESSAGES = [userMessage("Hi")];
const DIALECTS: {
  path: string;
  endpoint: "chat.completions" | "completions" | "responses" | "messages";
  body: JsonObject;
}[] = [
  {
    path: "/v1/chat/completions",
    endpoint: "chat.completions",
    // Asks for usage, so that no chunk is left out of the comparison.
    body: { messages: MESSAGES, stream_options: { include_usage: true } },
  },
  { path: "/v1/completions", endpoint: "completions", body: { prompt: "Hi" } },
  { path: "/v1/responses", endpoint: "responses", body: { input: "Hi" } },
  {
    path: "/v1/messages",
    endpoint: "messages",
    body: { max_tokens: 50, messages: MESSAGES },
  },
];

const FULL: Answer = {
  reasoning: ["Let me ", "think"],
  content: ["The answer ", "is 42"],
  tools: [
    { id: "call_a", name: "get_weather", arguments: ['{"city":', '"Faro"}'] },
    { id: "call_b", name: "get_time", arguments: ["{}"] },
  ],
};

suite("each dialect", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  /** The engine's own words with only the model's name exchanged. */
  const publicly = (scene: Scene, text: string) =>
    text.replaceAll(
      `"model":${JSON.stringify(scene.model.upstreamModel)}`,
      `"model":${JSON.stringify(scene.model.id)}`,
    );

  test.each(DIALECTS)(
    "$path streams the engine's events under the public model",
    async ({ path, body, endpoint }) => {
      const scene = await world.scene({
        model: { aliases: [`a-${endpoint}`] },
      });
      scene.engine.script = (call) => answer(call, FULL);
      const response = await scene.post(path, {
        ...body,
        model: `a-${endpoint}`,
        stream: true,
      });
      const reader = new SseReader(response);
      await reader.finish();
      const call = scene.engine.calls[0] ?? expect.unreachable();
      expect(call.path).toBe(path);
      const original = publicly(scene, streamEvents(call, FULL).join(""));
      const decode = (events: { event: string | null; data: string }[]) =>
        events.map(({ event, data }) => ({
          event,
          data: data === "[DONE]" ? data : parseJson(data),
        }));
      expect(decode(reader.events)).toEqual(decode(parseEvents(original)));
      expect(reader.raw).not.toContain(scene.model.upstreamModel);
      expect(await finalTrace(world.db, traceIdOf(response))).toMatchObject({
        endpoint,
        stream: true,
        status: "ok",
        httpStatus: 200,
      });
    },
  );

  test.each(DIALECTS)(
    "$path returns the engine's body under the public model",
    async ({ path, body, endpoint }) => {
      const scene = await world.scene();
      scene.engine.script = (call) => answer(call, FULL);
      const response = await scene.post(path, {
        ...body,
        model: scene.model.id,
      });
      expect(response.status).toBe(200);
      const call = scene.engine.calls[0] ?? expect.unreachable();
      const [step] = answer(call, FULL).steps;
      const original =
        step?.kind === "send" && typeof step.data === "string" ? step.data : "";
      expect(await bodyOf(response)).toEqual(
        parseJson(publicly(scene, original)),
      );
      expect(await finalTrace(world.db, traceIdOf(response))).toMatchObject({
        endpoint,
        stream: false,
        status: "ok",
        httpStatus: 200,
      });
    },
  );

  test("leaves the model's name alone inside the text", async () => {
    const scene = await world.scene();
    const text = `I am "model":"${scene.model.upstreamModel}"`;
    scene.engine.script = (call) => answer(call, { content: [text] });
    const whole = await bodyOf(await scene.chat());
    expect(pick(whole, "choices", 0, "message", "content")).toBe(text);
    const reader = new SseReader(await scene.chat({ stream: true }));
    await reader.finish();
    const said = reader.payloads
      .map((chunk) => pick(chunk, "choices", 0, "delta", "content"))
      .filter((content) => typeof content === "string");
    expect(said.join("")).toBe(text);
  });

  test("has its engine errors in its own shape", async () => {
    const scene = await world.scene();
    scene.engine.script = () => engineError(400, "Unsupported param: foo");
    for (const { path, body } of DIALECTS) {
      const response = await scene.post(path, {
        ...body,
        model: scene.model.id,
      });
      const error = await bodyOf(response);
      expect(response.status).toBe(400);
      expect(pick(error, "error", "message")).toBe("Unsupported param: foo");
      if (path === "/v1/messages") {
        expect(error).toEqual({
          type: "error",
          error: { type: expect.any(String), message: expect.any(String) },
        });
      } else {
        expect(pick(error, "type")).toBeUndefined();
        expect(pick(error, "error", "type")).toBeString();
      }
    }
  });

  test("survives an engine error that is not JSON", async () => {
    const scene = await world.scene();
    scene.engine.script = () => ({
      status: 502,
      headers: { "content-type": "text/html" },
      steps: [{ kind: "send", data: "<html>Bad gateway</html>" }],
    });
    const openAi = await scene.chat();
    expect(openAi.status).toBe(502);
    expect(pick(await bodyOf(openAi), "error", "message")).toBeString();
    await expectAnthropicError(
      await scene.post("/v1/messages", {
        model: scene.model.id,
        max_tokens: 5,
        messages: MESSAGES,
      }),
      502,
    );
  });

  test("identifies every response", async () => {
    const scene = await world.scene();
    const ids = new Set<string>();
    for (const stream of [false, true]) {
      const response = await scene.chat({ stream });
      expect(traceIdOf(response)).toMatch(/^tr_[A-Za-z0-9_-]{24}$/);
      expect(response.headers.get("x-request-id")).toBeTruthy();
      ids.add(traceIdOf(response));
    }
    expect(ids.size).toBe(2);
  });
});

suite("unusable requests", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const raw = (scene: Scene, path: string, body: BodyInit) =>
    fetch(`${world.gateway.url}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${scene.key.secret}`,
        "content-type": "application/json",
      },
      body,
    });

  test("are a 400 in the caller's dialect", async () => {
    const scene = await world.scene();
    const bodies = [
      "",
      "{",
      "null",
      '"text"',
      "[]",
      "{}",
      '{"model":7}',
      '{"model":null}',
    ];
    for (const body of bodies) {
      const response = await raw(scene, "/v1/chat/completions", body);
      expect(response.status).toBe(400);
      expect(await bodyOf(response)).toMatchObject({
        error: { message: expect.any(String), type: expect.any(String) },
      });
      await expectAnthropicError(await raw(scene, "/v1/messages", body), 400);
    }
    expect(scene.engine.calls.length).toBe(0);
  });

  test("nested past 200 levels are a 400, not a crash", async () => {
    const scene = await world.scene();
    const nested = (levels: number) =>
      `{"model":"${scene.model.id}","messages":[{"role":"user","content":"Hi"}],"extra":${"[".repeat(levels)}${"]".repeat(levels)}}`;
    const path = "/v1/chat/completions";
    expect((await raw(scene, path, nested(150))).status).toBe(200);
    for (const levels of [250, 100_000]) {
      expect((await raw(scene, path, nested(levels))).status).toBe(400);
    }
    expect(scene.engine.calls.length).toBe(1);
  });

  test("over 8 MB are a 413, announced or not", async () => {
    const scene = await world.scene({ model: { contextWindow: 100_000_000 } });
    const bodyOfSize = (size: number) =>
      JSON.stringify({
        model: scene.model.id,
        messages: [userMessage("x".repeat(size))],
      });
    const over = bodyOfSize(8_500_000);
    const announced = await raw(scene, "/v1/chat/completions", over);
    expect(announced.status).toBe(413);

    const bytes = new TextEncoder().encode(over);
    let offset = 0;
    const chunked = await raw(
      scene,
      "/v1/chat/completions",
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.length) return controller.close();
          controller.enqueue(bytes.subarray(offset, offset + 1_000_000));
          offset += 1_000_000;
        },
      }),
    );
    expect(chunked.status).toBe(413);
    expect(scene.engine.calls.length).toBe(0);

    const under = await raw(
      scene,
      "/v1/chat/completions",
      bodyOfSize(7_900_000),
    );
    expect(under.status).toBe(200);
  });
});

suite("other routes", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test("proxy token counting without a trace", async () => {
    const scene = await world.scene({ model: { aliases: ["counted"] } });
    const response = await scene.post("/v1/messages/count_tokens", {
      model: "counted",
      system: "Be brief",
      messages: MESSAGES,
    });
    expect(response.status).toBe(200);
    expect(await bodyOf(response)).toEqual({ input_tokens: 42 });
    expect(scene.engine.calls.length).toBe(1);
    expect(scene.engine.calls[0]?.path).toBe("/v1/messages/count_tokens");
    expect(scene.engine.calls[0]?.body).toMatchObject({
      model: scene.model.upstreamModel,
      system: "Be brief",
      messages: MESSAGES,
    });
    const rows = await world.db.orm
      .select()
      .from(traces)
      .where(eq(traces.modelId, scene.model.id));
    expect(rows).toEqual([]);
  });

  test("send the root to the console", async () => {
    const response = await fetch(`${world.gateway.url}/`, {
      redirect: "manual",
    });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "about:blank");
    expect(location.origin).toBe(CONSOLE_URL);
  });

  test("answer health checks with every engine down", async () => {
    const scene = await world.scene();
    await scene.engine.stop();
    expect((await fetch(`${world.gateway.url}/healthz`)).status).toBe(200);
  });

  test("are a JSON 404 when unknown", async () => {
    const scene = await world.scene();
    const url = world.gateway.url;
    const responses = [
      await fetch(`${url}/nope`),
      await fetch(`${url}/v1/chat/completions`),
      await fetch(`${url}/v1/../etc/passwd`),
      await scene.post("/v1/embeddings", { model: scene.model.id }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      await bodyOf(response);
    }
    expect(scene.engine.calls.length).toBe(0);
  });

  test("tell a missing model apart in each dialect", async () => {
    const scene = await world.scene();
    await expectOpenAiError(
      await scene.chat({ model: "nope" }),
      404,
      "model_not_found",
    );
    await expectAnthropicError(
      await scene.post("/v1/messages", {
        model: "nope",
        max_tokens: 5,
        messages: MESSAGES,
      }),
      404,
    );
  });
});
