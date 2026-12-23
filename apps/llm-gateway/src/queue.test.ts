import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { finalTrace, finalTracesOf } from "./testing/database";
import { deadUrl, engineError } from "./testing/engine";
import {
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
import { pick } from "./testing/json";
import { type Gate, gate, poll } from "./testing/poll";
import { answer } from "./testing/wire";

setDefaultTimeout(20_000);

const marker = (scene: Scene) =>
  scene.engine.calls.map((call) => pick(call.body, "messages", 0, "content"));
const say = (text: string) => ({ messages: [userMessage(text)] });

/** Keeps the first request at the engine until the gate opens. */
function holdFirst(scene: Scene): Gate {
  const hold = gate();
  scene.engine.script = async (call, index) => {
    if (index === 0) await hold.opened;
    return answer(call);
  };
  return hold;
}

suite("the queue", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test("runs higher priorities first, then in order of arrival", async () => {
    const scene = await world.scene({ key: { priority: 50 } });
    const low = await scene.addKey({ priority: 10 });
    const high = await scene.addKey({ priority: 90 });
    const hold = holdFirst(scene);
    const arrivals = [
      ["low 1", low],
      ["middle 1", scene.key],
      ["high 1", high],
      ["low 2", low],
      ["high 2", high],
      ["middle 2", scene.key],
    ] as const;

    const pending = [scene.chat(say("first"))];
    await poll("the first to run", () => scene.engine.active === 1);
    for (const [index, [text, key]] of arrivals.entries()) {
      pending.push(scene.chat(say(text), { key }));
      await untilQueued(world.gateway, scene.model.id, index + 1);
    }
    hold.open();
    for (const response of await Promise.all(pending)) {
      expect(response.status).toBe(200);
    }
    expect(marker(scene)).toEqual([
      "first",
      "high 1",
      "high 2",
      "middle 1",
      "middle 2",
      "low 1",
      "low 2",
    ]);
  });

  test("fills the model's concurrency and never exceeds it", async () => {
    for (const concurrency of [1, 3]) {
      const scene = await world.scene({ model: { concurrency } });
      const hold = gate();
      scene.engine.script = async (call) => {
        await hold.opened;
        return answer(call);
      };
      const pending = Array.from({ length: 12 }, (_, i) =>
        scene.chat({ stream: i % 2 === 0 }),
      );
      await untilQueued(world.gateway, scene.model.id, 12 - concurrency);
      await poll(
        "every place to be taken",
        () => scene.engine.active === concurrency,
      );
      hold.open();
      for (const response of await Promise.all(pending)) {
        expect(response.status).toBe(200);
        await response.text();
      }
      expect(scene.engine.calls.length).toBe(12);
      expect(scene.engine.maxActive).toBe(concurrency);
    }
  });

  test("of one model does not hold up another", async () => {
    const busy = await world.scene();
    const free = await world.scene();
    const hold = holdFirst(busy);
    const held = busy.chat();
    await poll("the busy model", () => busy.engine.active === 1);
    expect((await free.chat()).status).toBe(200);
    hold.open();
    expect((await held).status).toBe(200);
  });

  test("turns requests away once maxQueue are waiting", async () => {
    const scene = await world.scene({ model: { maxQueue: 2 } });
    const hold = holdFirst(scene);
    const running = scene.chat();
    await poll("the first to run", () => scene.engine.active === 1);
    const waiting = [scene.chat(), scene.chat()];
    await untilQueued(world.gateway, scene.model.id, 2);

    const refused = await scene.chat();
    const id = traceIdOf(refused);
    await expectOpenAiError(refused, 429, "queue_full");
    await expectAnthropicError(
      await scene.post("/v1/messages", {
        model: scene.model.id,
        max_tokens: 5,
        ...say("Hi"),
      }),
      429,
    );
    expect(await finalTrace(world.db, id)).toMatchObject({
      status: "rejected",
      httpStatus: 429,
      errorType: "queue_full",
    });
    hold.open();
    for (const response of await Promise.all([running, ...waiting])) {
      expect(response.status).toBe(200);
    }
    expect(scene.engine.calls.length).toBe(3);
  });

  test("still runs one request when nothing may wait", async () => {
    const scene = await world.scene({ model: { maxQueue: 0 } });
    const hold = holdFirst(scene);
    const running = scene.chat();
    await poll("the first to run", () => scene.engine.active === 1);
    await expectOpenAiError(await scene.chat(), 429, "queue_full");
    hold.open();
    expect((await running).status).toBe(200);
    expect((await scene.chat()).status).toBe(200);
  });

  test("gives up on a request after queueTimeoutMs", async () => {
    const scene = await world.scene({ model: { queueTimeoutMs: 1000 } });
    const hold = holdFirst(scene);
    const running = scene.chat();
    await poll("the first to run", () => scene.engine.active === 1);
    const start = Date.now();
    const late = await scene.chat();
    expect(Date.now() - start).toBeGreaterThanOrEqual(950);
    const id = traceIdOf(late);
    await expectOpenAiError(late, 503, "queue_timeout");
    expect(await finalTrace(world.db, id)).toMatchObject({
      status: "rejected",
      httpStatus: 503,
      errorType: "queue_timeout",
    });
    // The timeout is for waiting: the running request is past it by now.
    hold.open();
    expect((await running).status).toBe(200);
    expect(scene.engine.calls.length).toBe(1);
  });

  test("forgets a caller who leaves while waiting", async () => {
    const scene = await world.scene();
    const hold = holdFirst(scene);
    const running = scene.chat(say("running"));
    await poll("the first to run", () => scene.engine.active === 1);
    const caller = new AbortController();
    const leaving = scene
      .chat(say("leaving"), { signal: caller.signal })
      .catch(() => null);
    await untilQueued(world.gateway, scene.model.id, 1);
    const staying = scene.chat(say("staying"));
    await untilQueued(world.gateway, scene.model.id, 2);
    caller.abort();
    await leaving;
    await untilQueued(world.gateway, scene.model.id, 1);
    hold.open();
    await Promise.all([running, staying]);
    expect(marker(scene)).toEqual(["running", "staying"]);
    const traces = await finalTracesOf(world.db, scene.key.id, 3);
    expect(traces.map((trace) => trace.status).sort()).toEqual([
      "cancelled",
      "ok",
      "ok",
    ]);
  });

  test("moves on after errors and disconnects", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = async (call, index) => {
      if (index === 0) await never.opened;
      if (index === 1) return engineError(500, "Broken");
      return answer(call);
    };
    const caller = new AbortController();
    const first = scene.chat({}, { signal: caller.signal }).catch(() => null);
    await poll("the first to run", () => scene.engine.active === 1);
    const second = scene.chat();
    await untilQueued(world.gateway, scene.model.id, 1);
    const third = scene.chat();
    await untilQueued(world.gateway, scene.model.id, 2);
    caller.abort();
    await first;
    expect([(await second).status, (await third).status]).toEqual([500, 200]);
    never.open();
  });

  test("reports an unreachable engine and is free again", async () => {
    const scene = await world.scene({
      model: { upstreamUrl: await deadUrl(), maxQueue: 0 },
    });
    for (let i = 0; i < 3; i += 1) {
      const response = await scene.chat();
      const id = traceIdOf(response);
      const text = await expectOpenAiError(
        response,
        502,
        "upstream_unavailable",
      );
      expect(text).not.toContain(scene.model.upstreamUrl);
      expect(await finalTrace(world.db, id)).toMatchObject({
        status: "error",
        httpStatus: 502,
        errorType: "upstream_unavailable",
      });
    }
    await expectAnthropicError(
      await scene.post("/v1/messages", {
        model: scene.model.id,
        max_tokens: 5,
        ...say("Hi"),
      }),
      502,
    );
  });
});
