import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { finalTrace, seedPrompt } from "./testing/database";
import { send, sse, wait } from "./testing/engine";
import {
  bodyOf,
  createWorld,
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
import { SseReader } from "./testing/sse";
import { answer, streamEvents } from "./testing/wire";

setDefaultTimeout(20_000);

suite("internal routes", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const playground = (scene: Scene, fields: JsonObject = {}) =>
    world.gateway.internal("/internal/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: scene.model.id,
        messages: [userMessage("Hi")],
        ...fields,
      }),
    });

  test("look like any unknown route without the token", async () => {
    const scene = await world.scene();
    const { url } = world.gateway;
    const routes: [string, string][] = [
      ["GET", "/internal/state"],
      ["POST", "/internal/chat"],
      ["POST", "/internal/config/reload"],
      ["POST", "/internal/requests/tr_000000000000000000000000/cancel"],
      ["POST", "/internal/eval-runs/0b9d4c1e-7f25-4d3a-9d0e-5a8f6c2b1e47/wake"],
    ];
    const tokens = [
      null,
      "",
      "Bearer",
      "Bearer ",
      INTERNAL_TOKEN,
      `Bearer ${INTERNAL_TOKEN.slice(0, -1)}`,
      `Bearer ${INTERNAL_TOKEN}x`,
      `Bearer ${INTERNAL_TOKEN.slice(0, -1)}é`,
      `Bearer ${METRICS_TOKEN}`,
      `Bearer ${scene.key.secret}`,
    ];
    const ask = async (method: string, path: string, token: string | null) => {
      const response = await fetch(`${url}${path}`, {
        method,
        headers: token === null ? {} : { authorization: token },
        body:
          method === "POST"
            ? JSON.stringify({
                model: scene.model.id,
                messages: [userMessage("Hi")],
              })
            : undefined,
      });
      const text = (await response.text()).replaceAll(path, "<path>");
      return [response.status, response.headers.get("content-type"), text];
    };
    for (const [method, path] of routes) {
      const unknown = await ask(method, "/internal/nothing-here", null);
      expect(unknown[0]).toBe(404);
      for (const token of tokens) {
        expect(await ask(method, path, token)).toEqual(unknown);
      }
    }
    expect(scene.engine.calls.length).toBe(0);
  });

  test("do not open the public API to the internal token", async () => {
    const scene = await world.scene();
    const response = await scene.chat(
      {},
      { key: null, headers: { authorization: `Bearer ${INTERNAL_TOKEN}` } },
    );
    expect(response.status).toBe(401);
  });

  test("report what runs, what waits and in which order", async () => {
    const scene = await world.scene({ key: { priority: 10 } });
    const urgent = await scene.addKey({ priority: 90 });
    const [first, last] = [gate(), gate()];
    scene.engine.script = async (call, index) => {
      if (index > 0) return answer(call);
      await first.opened;
      const events = streamEvents(call, { content: ["one", "two", "three"] });
      return sse([
        send(events.slice(0, 3).join("")),
        wait(last.opened),
        send(events.slice(3).join("")),
      ]);
    };
    const mine = async () =>
      (await world.gateway.state()).requests.filter(
        (request) => request.modelId === scene.model.id,
      );

    const pending = scene.chat({ stream: true });
    await poll("the request", () => scene.engine.active === 1);
    const [prompting] = await mine();
    expect(prompting).toMatchObject({
      keyName: scene.key.name,
      source: "api",
      state: "prompt",
      position: null,
      outputTokens: 0,
    });
    first.open();
    const reader = new SseReader(await pending);
    await reader.until("two");
    const generating = await poll("generating", async () =>
      (await mine()).find((request) => request.state === "generating"),
    );
    expect(generating.traceId).toBe(prompting?.traceId ?? "");
    expect(generating.outputTokens).toBeGreaterThan(0);

    const patient = scene.chat();
    await untilQueued(world.gateway, scene.model.id, 1);
    const hurried = scene.chat({}, { key: urgent });
    await untilQueued(world.gateway, scene.model.id, 2);
    const waiting = (await mine())
      .filter((request) => request.state === "queued")
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    expect(waiting.map((request) => request.keyName)).toEqual([
      urgent.name,
      scene.key.name,
    ]);
    const [a, b] = waiting.map((request) => request.position ?? Number.NaN);
    expect((b ?? Number.NaN) - (a ?? Number.NaN)).toBe(1);
    const state = await world.gateway.state();
    expect(state.version).toBe("test");
    expect(state.models.find((m) => m.id === scene.model.id)).toMatchObject({
      running: 1,
      queued: 2,
    });

    last.open();
    await reader.finish();
    await Promise.all([patient, hurried]);
    await poll("an empty list", async () => (await mine()).length === 0);
  });

  test("cancel a running and a queued request", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = (call, index) =>
      index > 0
        ? answer(call)
        : sse([
            send(streamEvents(call).slice(0, 2).join("")),
            wait(never.opened),
          ]);
    const cancel = (id: string) =>
      world.gateway.internal(`/internal/requests/${id}/cancel`, {
        method: "POST",
      });

    const response = await scene.chat({ stream: true });
    const reader = new SseReader(response);
    await reader.until("Hello");
    const waiting = scene.chat();
    await untilQueued(world.gateway, scene.model.id, 1);
    const queued = await poll("the queued request", async () =>
      (await world.gateway.state()).requests.find(
        (request) =>
          request.modelId === scene.model.id && request.state === "queued",
      ),
    );

    expect((await cancel(queued.traceId)).status).toBe(204);
    await waiting;
    expect((await finalTrace(world.db, queued.traceId)).status).toBe(
      "cancelled",
    );

    const running = traceIdOf(response);
    expect((await cancel(running)).status).toBe(204);
    await poll(
      "the engine to be told",
      () => scene.engine.calls[0]?.disconnected,
    );
    expect((await finalTrace(world.db, running)).status).toBe("cancelled");
    // The caller is not left hanging, however the stream words its end.
    await reader.finish().catch(() => null);

    expect((await cancel(running)).status).toBe(404);
    expect((await cancel(`tr_${"0".repeat(24)}`)).status).toBe(404);
    expect(scene.engine.calls.length).toBe(1);
    expect((await scene.chat()).status).toBe(200);
    never.open();
  });

  test("chat for the playground without a key, traced", async () => {
    const scene = await world.scene({
      model: { defaultParams: { temperature: 0.3 } },
    });
    const prompt = await seedPrompt(
      world.db,
      [
        {
          messages: [{ role: "system", content: "Be {{mood}}" }],
          params: {},
        },
      ],
      1,
    );
    const whole = await playground(scene, {
      prompt: { name: prompt.name, variables: { mood: "kind" } },
    });
    expect(whole.status).toBe(200);
    expect(pick(await bodyOf(whole), "model")).toBe(scene.model.id);
    expect(scene.engine.calls[0]?.body).toMatchObject({
      model: scene.model.upstreamModel,
      temperature: 0.3,
      messages: [{ role: "system", content: "Be kind" }, userMessage("Hi")],
    });
    expect(
      JSON.stringify([...(scene.engine.calls[0]?.headers ?? [])]),
    ).not.toContain(INTERNAL_TOKEN);

    const streamed = await playground(scene, { stream: true });
    const reader = new SseReader(streamed);
    await reader.finish();
    expect(reader.events.at(-1)?.data).toBe("[DONE]");
    for (const response of [whole, streamed]) {
      expect(await finalTrace(world.db, traceIdOf(response))).toMatchObject({
        source: "playground",
        keyName: "playground",
        keyId: null,
        status: "ok",
        endpoint: "chat.completions",
        completionTokens: 7,
      });
    }
  });
});
