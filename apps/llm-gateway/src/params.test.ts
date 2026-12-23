import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { finalTrace, seedPrompt } from "./testing/database";
import {
  createWorld,
  ENGINE_KEY,
  ENGINE_KEY_ENV,
  expectOpenAiError,
  type Scene,
  suite,
  traceIdOf,
  userMessage,
  type World,
} from "./testing/harness";
import { type JsonObject, pick } from "./testing/json";

setDefaultTimeout(20_000);

let world: World;
const useWorld = () => {
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());
};

/** Sends one chat request and returns the body the engine got. */
async function sent(scene: Scene, fields: JsonObject = {}) {
  const response = await scene.chat(fields);
  expect(response.status).toBe(200);
  const call = scene.engine.calls.at(-1);
  if (!call) throw new Error("The engine was not called");
  return call.body;
}

suite("parameters", () => {
  useWorld();

  test("fall back to the model's and yield to the caller's", async () => {
    const scene = await world.scene({
      model: { defaultParams: { temperature: 0.2, top_p: 0.8, top_k: 20 } },
    });
    expect(await sent(scene)).toMatchObject({
      temperature: 0.2,
      top_p: 0.8,
      top_k: 20,
    });
    // Zero is a value, not an absence.
    expect(await sent(scene, { temperature: 0, top_p: 0.5 })).toMatchObject({
      temperature: 0,
      top_p: 0.5,
      top_k: 20,
    });
  });

  test("pass through when the gateway does not know them", async () => {
    const scene = await world.scene();
    const extra = {
      logit_bias: { "42": -1 },
      grammar: 'root ::= "a"',
      tools: [{ type: "function", function: { name: "f", parameters: {} } }],
      something_new: [1, { a: null }],
    };
    const body = await sent(scene, extra);
    expect(body).toMatchObject(extra);
    expect(body.messages).toEqual([userMessage("Hi")]);
    expect(body.model).toBe(scene.model.upstreamModel);
  });

  test("turn enable_thinking into a template argument", async () => {
    const scene = await world.scene({
      model: { defaultParams: { enable_thinking: false } },
    });
    const byDefault = await sent(scene);
    expect(byDefault.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(byDefault).not.toHaveProperty("enable_thinking");

    const asked = await sent(scene, { enable_thinking: true });
    expect(asked.chat_template_kwargs).toEqual({ enable_thinking: true });
    expect(asked).not.toHaveProperty("enable_thinking");
  });

  test("keep the caller's own template arguments", async () => {
    const scene = await world.scene({
      model: { defaultParams: { enable_thinking: false } },
    });
    const other = await sent(scene, { chat_template_kwargs: { style: "x" } });
    expect(other.chat_template_kwargs).toEqual({
      style: "x",
      enable_thinking: false,
    });
    const own = await sent(scene, {
      chat_template_kwargs: { enable_thinking: true },
    });
    expect(own.chat_template_kwargs).toEqual({ enable_thinking: true });
  });
});

suite("the output limit", () => {
  useWorld();

  const FIELDS = [
    "max_tokens",
    "max_completion_tokens",
    "max_output_tokens",
  ] as const;
  /** The distinct limits the engine was given, under whichever names. */
  const limits = (body: JsonObject) => [
    ...new Set(FIELDS.flatMap((name) => body[name] ?? [])),
  ];

  test("is the lower of the key's and the model's", async () => {
    const low = await world.scene({
      model: { maxOutputTokens: 100 },
      key: { maxOutputTokens: 50 },
    });
    expect(limits(await sent(low, { max_tokens: 500 }))).toEqual([50]);
    const high = await world.scene({
      model: { maxOutputTokens: 100 },
      key: { maxOutputTokens: 200 },
    });
    expect(limits(await sent(high, { max_tokens: 500 }))).toEqual([100]);
  });

  test("leaves a smaller request alone", async () => {
    const scene = await world.scene({ key: { maxOutputTokens: 50 } });
    expect(limits(await sent(scene, { max_tokens: 49 }))).toEqual([49]);
    expect(limits(await sent(scene, { max_tokens: 50 }))).toEqual([50]);
    expect(limits(await sent(scene, { max_tokens: 51 }))).toEqual([50]);
  });

  test("clamps max_completion_tokens and both together", async () => {
    const scene = await world.scene({ key: { maxOutputTokens: 50 } });
    const only = await sent(scene, { max_completion_tokens: 500 });
    expect(limits(only)).toEqual([50]);
    const both = await sent(scene, {
      max_completion_tokens: 500,
      max_tokens: 600,
    });
    expect(limits(both)).toEqual([50]);
  });

  test("is set when the caller asks for none", async () => {
    const scene = await world.scene({ key: { maxOutputTokens: 50 } });
    expect(limits(await sent(scene))).toEqual([50]);
  });

  test("is absent when nobody sets one", async () => {
    const scene = await world.scene();
    expect(limits(await sent(scene))).toEqual([]);
  });

  test("clamps the model's own default", async () => {
    const scene = await world.scene({
      model: { defaultParams: { max_tokens: 500 } },
      key: { maxOutputTokens: 50 },
    });
    expect(limits(await sent(scene))).toEqual([50]);
    const small = await world.scene({
      model: { defaultParams: { max_tokens: 20 } },
      key: { maxOutputTokens: 50 },
    });
    expect(limits(await sent(small))).toEqual([20]);
  });

  test("default yields to the caller under either name", async () => {
    const scene = await world.scene({
      model: { defaultParams: { max_tokens: 20 } },
    });
    expect(limits(await sent(scene, { max_tokens: 30 }))).toEqual([30]);
    const newer = await sent(scene, { max_completion_tokens: 30 });
    expect(limits(newer)).toEqual([30]);
  });

  test("applies in every dialect under its own name", async () => {
    const scene = await world.scene({ key: { maxOutputTokens: 50 } });
    const model = scene.model.id;
    const messages = [userMessage("Hi")];
    const cases: [string, JsonObject, string][] = [
      ["/v1/completions", { model, prompt: "Hi" }, "max_tokens"],
      ["/v1/responses", { model, input: "Hi" }, "max_output_tokens"],
      ["/v1/messages", { model, messages }, "max_tokens"],
    ];
    for (const [path, body, field] of cases) {
      for (const more of [{}, { [field]: 500 }]) {
        expect((await scene.post(path, { ...body, ...more })).status).toBe(200);
        expect(scene.engine.calls.at(-1)?.body[field]).toBe(50);
      }
      await scene.post(path, { ...body, [field]: 30 });
      expect(scene.engine.calls.at(-1)?.body[field]).toBe(30);
    }
  });
});

suite("prompts from the registry", () => {
  useWorld();

  const system = (content: string) =>
    ({ role: "system", content }) as const satisfies JsonObject;

  test("go before the caller's messages, filled in", async () => {
    const scene = await world.scene();
    const prompt = await seedPrompt(
      world.db,
      [
        {
          messages: [
            system("You help {{name}} with {{topic}}. Yes, {{topic}}."),
            { role: "user", content: "Hello, I am {{name}}" },
          ],
          params: {},
        },
      ],
      1,
    );
    const body = await sent(scene, {
      prompt: { name: prompt.name, variables: { name: "Ada", topic: "maths" } },
      messages: [userMessage("What is {{this}}?")],
    });
    expect(body.messages).toEqual([
      system("You help Ada with maths. Yes, maths."),
      userMessage("Hello, I am Ada"),
      userMessage("What is {{this}}?"),
    ]);
    expect(body).not.toHaveProperty("prompt");
  });

  test("stand alone when the caller sends no messages", async () => {
    const scene = await world.scene();
    const prompt = await seedPrompt(
      world.db,
      [{ messages: [{ role: "user", content: "Tell a joke" }], params: {} }],
      1,
    );
    const response = await scene.post("/v1/chat/completions", {
      model: scene.model.id,
      prompt: { name: prompt.name },
    });
    expect(response.status).toBe(200);
    expect(scene.engine.calls[0]?.body.messages).toEqual([
      userMessage("Tell a joke"),
    ]);
  });

  test("take a variable's value literally", async () => {
    const scene = await world.scene();
    const prompt = await seedPrompt(
      world.db,
      [{ messages: [system("{{a}}|{{b}}")], params: {} }],
      1,
    );
    const body = await sent(scene, {
      prompt: { name: prompt.name, variables: { a: "$& $1 $$ {{b}}", b: "B" } },
    });
    expect(pick(body.messages, 0, "content")).toBe("$& $1 $$ {{b}}|B");
  });

  test("default to production, not to the latest version", async () => {
    const scene = await world.scene();
    const prompt = await seedPrompt(
      world.db,
      ["one", "two", "three"].map((text) => ({
        messages: [system(text)],
        params: {},
      })),
      2,
    );
    const name = prompt.name;
    const byDefault = await scene.chat({ prompt: { name } });
    expect(byDefault.status).toBe(200);
    expect(pick(scene.engine.calls[0]?.body, "messages", 0, "content")).toBe(
      "two",
    );
    const third = await sent(scene, { prompt: { name, version: 3 } });
    expect(pick(third.messages, 0, "content")).toBe("three");

    const trace = await finalTrace(world.db, traceIdOf(byDefault));
    expect([trace.promptId, trace.promptVersion]).toEqual([prompt.id, 2]);
  });

  test("that do not exist are a 404", async () => {
    const scene = await world.scene();
    const versions = [{ messages: [system("x")], params: {} }];
    const draft = await seedPrompt(world.db, versions, null);
    const live = await seedPrompt(world.db, versions, 1);
    const missing: JsonObject[] = [
      { name: "never-written" },
      { name: draft.name },
      { name: live.name, version: 2 },
    ];
    for (const prompt of missing) {
      const response = await scene.chat({ prompt });
      const id = traceIdOf(response);
      await expectOpenAiError(response, 404, "prompt_not_found");
      expect(await finalTrace(world.db, id)).toMatchObject({
        status: "rejected",
        httpStatus: 404,
        errorType: "prompt_not_found",
      });
    }
    expect(scene.engine.calls.length).toBe(0);
  });

  test("with a variable missing are a 400 naming it", async () => {
    const scene = await world.scene();
    const prompt = await seedPrompt(
      world.db,
      [{ messages: [system("{{given}} {{absent}}")], params: {} }],
      1,
    );
    const response = await scene.chat({
      prompt: { name: prompt.name, variables: { given: "x" } },
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("absent");
    expect(scene.engine.calls.length).toBe(0);
  });

  test("put their parameters between the model's and the caller's", async () => {
    const scene = await world.scene({
      model: { defaultParams: { temperature: 0.1, top_p: 0.1, top_k: 1 } },
    });
    const prompt = await seedPrompt(
      world.db,
      [
        {
          messages: [system("x")],
          params: { temperature: 0.5, top_p: 0.5 },
        },
      ],
      1,
    );
    const body = await sent(scene, {
      prompt: { name: prompt.name },
      temperature: 0.9,
    });
    expect(body).toMatchObject({ temperature: 0.9, top_p: 0.5, top_k: 1 });
  });

  test("leave OpenAI's own prompt object in responses alone", async () => {
    const scene = await world.scene();
    const prompt = { id: "pmpt_123", version: "2", variables: { a: "b" } };
    const response = await scene.post("/v1/responses", {
      model: scene.model.id,
      input: "Hi",
      prompt,
    });
    expect(response.status).toBe(200);
    expect(scene.engine.calls[0]?.body.prompt).toEqual(prompt);
  });
});

suite("what the engine sees of the caller", () => {
  useWorld();

  test("is content-type and accept, and the engine's own key", async () => {
    const scene = await world.scene({
      model: { upstreamKeyEnv: ENGINE_KEY_ENV },
    });
    const headers = {
      accept: "application/json",
      cookie: "session=caller-marker",
      "user-agent": "caller-marker/1.0",
      "x-user-id": "caller-marker",
      "x-session-id": "caller-marker",
      "x-tags": "caller-marker",
      "x-custom": "caller-marker",
      "x-forwarded-for": "203.0.113.9",
      "cf-connecting-ip": "203.0.113.9",
      "openai-organization": "caller-marker",
      "anthropic-beta": "caller-marker",
    };
    expect((await scene.chat({}, { headers })).status).toBe(200);
    const seen = scene.engine.calls[0]?.headers ?? new Headers();
    expect(seen.get("authorization")).toBe(`Bearer ${ENGINE_KEY}`);
    expect(seen.get("content-type")).toContain("application/json");
    expect(seen.get("x-api-key")).toBeNull();
    const values = JSON.stringify([...seen.entries()]);
    expect(values).not.toContain("caller-marker");
    expect(values).not.toContain("203.0.113.9");
    expect(values).not.toContain(scene.key.secret);
  });

  test("never includes the caller's key, however it was sent", async () => {
    const scene = await world.scene();
    await scene.chat();
    await scene.chat({}, { headers: { "x-api-key": scene.key.secret } });
    expect(scene.engine.calls.length).toBe(2);
    for (const call of scene.engine.calls) {
      const all = JSON.stringify([...call.headers.entries(), call.text]);
      expect(all).not.toContain(scene.key.secret);
      expect(call.headers.get("authorization")).toBeNull();
    }
  });
});
