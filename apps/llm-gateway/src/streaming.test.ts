import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { finalTrace, finalTracesOf, readPayload } from "./testing/database";
import {
  deadUrl,
  die,
  engineError,
  type Script,
  send,
  sse,
  wait,
} from "./testing/engine";
import {
  bodyOf,
  createWorld,
  expectOpenAiError,
  type Scene,
  suite,
  traceIdOf,
  untilQueued,
  userMessage,
  type World,
} from "./testing/harness";
import { type JsonObject, type JsonValue, pick } from "./testing/json";
import { gate, poll } from "./testing/poll";
import { SseReader } from "./testing/sse";
import { answer, streamEvents } from "./testing/wire";

setDefaultTimeout(20_000);

const KEEPALIVE_MS = 50;
/** Text whose UTF-8 has characters of 2, 3 and 4 bytes. */
const UNICODE = ["Olá ", "日本語 ", "👩‍🚀 çok ", "güzel €"];

const contentOf = (payloads: JsonValue[]) =>
  payloads
    .map((chunk) => pick(chunk, "choices", 0, "delta", "content"))
    .filter((text) => typeof text === "string")
    .join("");
const errorsIn = (payloads: JsonValue[]) =>
  payloads.filter((payload) => pick(payload, "error") !== undefined);

const DIALECTS: [string, (scene: Scene) => JsonObject][] = [
  [
    "/v1/chat/completions",
    (s) => ({ model: s.model.id, messages: [userMessage("Hi")] }),
  ],
  ["/v1/completions", (s) => ({ model: s.model.id, prompt: "Hi" })],
  ["/v1/responses", (s) => ({ model: s.model.id, input: "Hi" })],
  [
    "/v1/messages",
    (s) => ({
      model: s.model.id,
      max_tokens: 50,
      messages: [userMessage("Hi")],
    }),
  ],
];

suite("streams", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test.each(DIALECTS)(
    "of %s arrive as they are written",
    async (path, body) => {
      const scene = await world.scene();
      const gates = [gate(), gate(), gate()];
      scene.engine.script = (call) => {
        const events = streamEvents(call, { content: ["one", "two", "three"] });
        const at = (text: string) =>
          events.findIndex((event) => event.includes(`"${text}"`)) + 1;
        const [first, second] = [at("one"), at("two")];
        return sse([
          send(events.slice(0, first).join("")),
          wait(gates[0]?.opened ?? Promise.resolve()),
          send(events.slice(first, second).join("")),
          wait(gates[1]?.opened ?? Promise.resolve()),
          send(events.slice(second).join("")),
        ]);
      };
      const response = await scene.post(path, { ...body(scene), stream: true });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      const reader = new SseReader(response);
      await reader.until('"one"');
      expect(scene.engine.active).toBe(1);
      expect(reader.raw).not.toContain('"two"');
      gates[0]?.open();
      await reader.until('"two"');
      expect(scene.engine.active).toBe(1);
      expect(reader.raw).not.toContain('"three"');
      gates[1]?.open();
      await reader.finish();
      expect(reader.raw).toContain('"three"');
    },
  );

  test.each([1, 2, 3, 7])(
    "survive being cut every %d bytes, mid-character or not",
    async (size) => {
      const scene = await world.scene();
      scene.engine.script = (call) => {
        const bytes = new TextEncoder().encode(
          streamEvents(call, { content: UNICODE }).join(""),
        );
        const steps = [];
        for (let i = 0; i < bytes.length; i += size) {
          steps.push(send(bytes.slice(i, i + size)));
        }
        return sse(steps);
      };
      const response = await scene.chat({ stream: true });
      const reader = new SseReader(response);
      await reader.finish();
      expect(contentOf(reader.payloads)).toBe(UNICODE.join(""));
      expect(reader.events.at(-1)?.data).toBe("[DONE]");
      const id = traceIdOf(response);
      expect((await finalTrace(world.db, id)).status).toBe("ok");
      expect((await readPayload(world.db, id))?.outputText).toBe(
        UNICODE.join(""),
      );
    },
  );

  test("survive several events in one chunk", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) =>
      sse([send(streamEvents(call, { content: UNICODE }).join(""))]);
    const reader = new SseReader(await scene.chat({ stream: true }));
    await reader.finish();
    expect(contentOf(reader.payloads)).toBe(UNICODE.join(""));
  });

  test("ask for usage but only pass it on when the caller did", async () => {
    const scene = await world.scene();
    const read = async (fields: JsonObject) => {
      const response = await scene.chat({ stream: true, ...fields });
      const reader = new SseReader(response);
      await reader.finish();
      expect(scene.engine.calls.at(-1)?.body.stream_options).toMatchObject({
        include_usage: true,
      });
      expect(reader.events.at(-1)?.data).toBe("[DONE]");
      expect(contentOf(reader.payloads)).toBe("Hello world");
      const trace = await finalTrace(world.db, traceIdOf(response));
      expect(trace.completionTokens).toBe(7);
      return reader.payloads;
    };
    const silent: JsonObject[] = [
      {},
      { stream_options: { include_usage: false } },
    ];
    for (const fields of silent) {
      const payloads = await read(fields);
      for (const payload of payloads) {
        expect(pick(payload, "usage") ?? null).toBeNull();
        expect(pick(payload, "choices", 0)).toBeDefined();
      }
    }
    const asked = await read({ stream_options: { include_usage: true } });
    expect(pick(asked.at(-1), "usage", "total_tokens")).toBe(31);
    expect(pick(asked.at(-1), "choices")).toEqual([]);
  });

  test("tell the engine when the caller hangs up", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = (call) =>
      sse([
        ...streamEvents(call, { content: ["partial ", "answer"] })
          .slice(0, 3)
          .map((text) => send(text)),
        wait(never.opened),
      ]);
    const caller = new AbortController();
    const response = await scene.chat(
      { stream: true },
      { signal: caller.signal },
    );
    await new SseReader(response).until("answer");
    caller.abort();
    await poll(
      "the engine to be told",
      () => scene.engine.calls[0]?.disconnected,
    );
    const id = traceIdOf(response);
    const trace = await finalTrace(world.db, id);
    expect(trace.status).toBe("cancelled");
    expect(trace.finishedAt).toBeInstanceOf(Date);
    const payload = await readPayload(world.db, id);
    expect(payload?.outputText).toBe("partial answer");
    never.open();
  });

  test("stop at the engine while it still reads the prompt", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = async (call) => {
      await never.opened;
      return answer(call);
    };
    for (const stream of [false, true]) {
      const caller = new AbortController();
      const pending = scene
        .chat({ stream }, { signal: caller.signal })
        .catch(() => null);
      const index = stream ? 1 : 0;
      await poll("the request", () => scene.engine.calls.length === index + 1);
      caller.abort();
      await pending;
      await poll(
        "the engine to be told",
        () => scene.engine.calls[index]?.disconnected,
      );
    }
    const traces = await finalTracesOf(world.db, scene.key.id, 2);
    expect(traces.map((trace) => trace.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    never.open();
  });

  test("also stop when only the request's signal is aborted", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = async (call) => {
      await never.opened;
      return answer(call);
    };
    const caller = new AbortController();
    const pending = world.gateway.gateway
      .fetch(
        new Request("http://gateway/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${scene.key.secret}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: scene.model.id,
            messages: [userMessage("Hi")],
          }),
          signal: caller.signal,
        }),
      )
      .catch(() => null);
    await poll("the request", () => scene.engine.calls.length === 1);
    caller.abort();
    await poll(
      "the engine to be told",
      () => scene.engine.calls[0]?.disconnected,
    );
    const [trace] = await finalTracesOf(world.db, scene.key.id, 1);
    expect(trace?.status).toBe("cancelled");
    never.open();
    await pending;
  });

  test("keep an early failure's true status without streaming", async () => {
    const scene = await world.scene();
    for (const status of [400, 500, 503]) {
      scene.engine.script = () => engineError(status, `engine says ${status}`);
      const response = await scene.chat();
      expect(response.status).toBe(status);
      expect(pick(await bodyOf(response), "error", "message")).toBe(
        `engine says ${status}`,
      );
      expect(await finalTrace(world.db, traceIdOf(response))).toMatchObject({
        status: "error",
        httpStatus: status,
      });
    }
  });

  test("end in an error when the engine dies on the way", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) =>
      sse([
        ...streamEvents(call)
          .slice(0, 2)
          .map((text) => send(text)),
        die,
      ]);
    const response = await scene.chat({ stream: true });
    const reader = new SseReader(response);
    await reader.finish();
    expect(contentOf(reader.payloads)).toBe("Hello");
    expect(errorsIn(reader.payloads).length).toBe(1);
    const id = traceIdOf(response);
    const trace = await finalTrace(world.db, id);
    expect(trace.status).toBe("error");
    expect(trace.errorMessage).toBeTruthy();
    expect((await readPayload(world.db, id))?.outputText).toBe("Hello");
  });

  test("leave nothing unfinished behind", async () => {
    await poll("every trace to be final", async () => {
      const { rows } = await world.db.pool.query(
        "SELECT id FROM traces WHERE status IN ('queued', 'running') OR finished_at IS NULL",
      );
      return rows.length === 0;
    });
  });
});

suite("keepalives", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld({ keepaliveMs: KEEPALIVE_MS });
  });
  afterAll(() => world?.close());

  const slowly =
    (delayMs: number): Script =>
    async (call) => {
      await Bun.sleep(delayMs);
      return answer(call);
    };

  test("keep a stream alive while the engine reads the prompt", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const response = await scene.chat({ stream: true });
    expect(response.status).toBe(200);
    const reader = new SseReader(response);
    const start = performance.now();
    for (let i = 0; i < 4; i += 1) {
      expect(await reader.next()).toEqual({
        kind: "comment",
        text: "keepalive",
      });
    }
    // Four of them take at least three intervals; timers may fire early.
    expect(performance.now() - start).toBeGreaterThan(KEEPALIVE_MS * 2.5);
    expect(reader.raw.startsWith(": keepalive\n\n")).toBe(true);
    hold.open();
    await reader.finish();
    expect(contentOf(reader.payloads)).toBe("Hello world");
  });

  test("keep a stream alive while it waits its turn", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = async (call, index) => {
      if (index === 0) await hold.opened;
      return answer(call);
    };
    const first = scene.chat({ stream: true });
    await poll("the first to run", () => scene.engine.active === 1);
    const queued = await scene.chat({ stream: true });
    expect(queued.status).toBe(200);
    const reader = new SseReader(queued);
    expect(await reader.next()).toEqual({ kind: "comment", text: "keepalive" });
    expect(scene.engine.calls.length).toBe(1);
    hold.open();
    await (await first).text();
    await reader.finish();
    expect(contentOf(reader.payloads)).toBe("Hello world");
  });

  test("never land inside an event or a character", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) => {
      const text = streamEvents(call, { content: UNICODE }).join("");
      const bytes = new TextEncoder().encode(text);
      const encoded = (part: string) => new TextEncoder().encode(part).length;
      // Inside the astronaut's four bytes, inside a JSON key, between the two
      // newlines that end an event, and right after the "data" of one.
      const cuts = [
        encoded(text.slice(0, text.indexOf("👩"))) + 2,
        encoded(text.slice(0, text.indexOf('"delta"'))) + 3,
        encoded(text.slice(0, text.indexOf("\n\n"))) + 1,
        encoded(text.slice(0, text.lastIndexOf("data"))) + 4,
      ].sort((a, b) => a - b);
      const steps = [];
      let from = 0;
      for (const cut of [...cuts, bytes.length]) {
        steps.push(
          send(bytes.slice(from, cut)),
          wait(Bun.sleep(KEEPALIVE_MS * 4 * (steps.length / 2 + 1))),
        );
        from = cut;
      }
      return sse(steps.slice(0, -1));
    };
    const reader = new SseReader(await scene.chat({ stream: true }));
    await reader.finish();
    expect(contentOf(reader.payloads)).toBe(UNICODE.join(""));
    expect(reader.events.at(-1)?.data).toBe("[DONE]");
  });

  test("continue in the middle of a stream that goes quiet", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = (call) => {
      const events = streamEvents(call);
      return sse([
        send(events.slice(0, 2).join("")),
        wait(hold.opened),
        send(events.slice(2).join("")),
      ]);
    };
    const reader = new SseReader(await scene.chat({ stream: true }));
    await reader.until("Hello");
    const before = reader.comments.length;
    await reader.next();
    await reader.next();
    expect(reader.comments.length).toBe(before + 2);
    hold.open();
    await reader.finish();
    expect(contentOf(reader.payloads)).toBe("Hello world");
  });

  test("are pings to Anthropic callers once the message started", async () => {
    const scene = await world.scene();
    const [start, middle] = [gate(), gate()];
    scene.engine.script = async (call) => {
      await start.opened;
      const events = streamEvents(call);
      return sse([
        send(events[0] ?? ""),
        wait(middle.opened),
        send(events.slice(1).join("")),
      ]);
    };
    const response = await scene.post("/v1/messages", {
      model: scene.model.id,
      max_tokens: 50,
      stream: true,
      messages: [userMessage("Hi")],
    });
    const reader = new SseReader(response);
    expect(await reader.next()).toEqual({ kind: "comment", text: "keepalive" });
    start.open();
    expect((await reader.nextEvent()).event).toBe("message_start");
    const ping = await reader.next();
    expect(ping).toMatchObject({ kind: "event", event: "ping" });
    expect(pick(reader.payloads.at(-1), "type")).toBe("ping");
    middle.open();
    await reader.finish();
    const names = reader.events
      .map((event) => event.event)
      .filter((name) => name !== "ping");
    expect(names).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ]);
  });

  test("turn a late failure into the dialect's error event", async () => {
    for (const [path, body] of DIALECTS) {
      const scene = await world.scene();
      const hold = gate();
      scene.engine.script = async () => {
        await hold.opened;
        return engineError(500, "The engine fell over");
      };
      const response = await scene.post(path, { ...body(scene), stream: true });
      expect(response.status).toBe(200);
      const reader = new SseReader(response);
      expect((await reader.next())?.kind).toBe("comment");
      hold.open();
      await reader.finish();
      const failure = reader.events.find((event) =>
        event.data.includes("The engine fell over"),
      );
      const payload = reader.payloads.find((p) =>
        JSON.stringify(p).includes("The engine fell over"),
      );
      if (path === "/v1/messages") {
        expect(failure?.event).toBe("error");
        expect(payload).toEqual({
          type: "error",
          error: { type: expect.any(String), message: expect.any(String) },
        });
      } else if (path === "/v1/responses") {
        expect(["error", "response.failed"]).toContain(
          String(pick(payload, "type")),
        );
      } else {
        expect(pick(payload, "error", "message")).toBeString();
        expect(pick(payload, "type")).toBeUndefined();
      }
      const trace = await finalTrace(world.db, traceIdOf(response));
      expect(trace.status).toBe("error");
    }
  });

  test("turn a queue timeout into an error event as well", async () => {
    const scene = await world.scene({ model: { queueTimeoutMs: 1000 } });
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const first = scene.chat();
    await poll("the first to run", () => scene.engine.active === 1);
    const response = await scene.chat({ stream: true });
    const reader = new SseReader(response);
    await reader.finish();
    expect(reader.comments.length).toBeGreaterThan(0);
    const [error] = errorsIn(reader.payloads);
    expect(pick(error, "error", "code")).toBe("queue_timeout");
    expect(await finalTrace(world.db, traceIdOf(response))).toMatchObject({
      status: "rejected",
      errorType: "queue_timeout",
    });
    hold.open();
    await (await first).text();
  });

  test.each(DIALECTS)(
    "pad a slow JSON body of %s with spaces",
    async (path, body) => {
      const scene = await world.scene();
      scene.engine.script = slowly(KEEPALIVE_MS * 5);
      const response = await scene.post(path, body(scene));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      const text = await response.text();
      expect(text).toMatch(/^ {2,}\{/);
      const plain = await scene.engine.script(
        scene.engine.calls[0] ?? expect.unreachable(),
        0,
      );
      const [step] = plain.steps;
      const original =
        step?.kind === "send" && typeof step.data === "string" ? step.data : "";
      expect(JSON.parse(text)).toEqual(
        JSON.parse(
          original.replace(
            JSON.stringify(scene.model.upstreamModel),
            JSON.stringify(scene.model.id),
          ),
        ),
      );
    },
  );

  test("send the first space before the engine has answered", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const response = await scene.chat();
    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value).trim()).toBe("");
    expect(scene.engine.active).toBe(1);
    hold.open();
    await reader?.cancel();
  });

  test("carry a late failure in the JSON body", async () => {
    const scene = await world.scene();
    scene.engine.script = async () => {
      await Bun.sleep(KEEPALIVE_MS * 4);
      return engineError(500, "Too late");
    };
    const response = await scene.chat();
    expect(response.status).toBe(200);
    const id = traceIdOf(response);
    expect(pick(await bodyOf(response), "error", "message")).toBe("Too late");
    expect((await finalTrace(world.db, id)).status).toBe("error");

    const anthropic = await scene.post("/v1/messages", {
      model: scene.model.id,
      max_tokens: 5,
      messages: [userMessage("Hi")],
    });
    expect(await bodyOf(anthropic)).toEqual({
      type: "error",
      error: { type: expect.any(String), message: "Too late" },
    });
  });

  test("do not hide a hang-up from the engine or the queue", async () => {
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = async (call) => {
      await never.opened;
      return answer(call);
    };
    const callers = [new AbortController(), new AbortController()];
    const responses: Response[] = [];
    for (const [index, stream] of [false, true].entries()) {
      const signal = callers[index]?.signal;
      const response = await scene.chat({ stream }, { signal });
      responses.push(response);
      await response.body?.getReader().read();
    }
    await untilQueued(world.gateway, scene.model.id, 1);
    callers[1]?.abort();
    await untilQueued(world.gateway, scene.model.id, 0);
    callers[0]?.abort();
    await poll(
      "the engine to be told",
      () => scene.engine.calls[0]?.disconnected,
    );
    expect(scene.engine.calls.length).toBe(1);
    for (const response of responses) {
      const trace = await finalTrace(world.db, traceIdOf(response));
      expect(trace.status).toBe("cancelled");
    }
    never.open();
  });

  test("are not sent to requests refused up front", async () => {
    const scene = await world.scene({ key: { requestsPerDay: 1 } });
    await (await scene.chat()).text();
    await expectOpenAiError(
      await scene.chat({ stream: true }),
      429,
      "rate_limit_exceeded",
    );
  });

  test("leave an unreachable engine a readable error", async () => {
    const scene = await world.scene({
      model: { upstreamUrl: await deadUrl() },
    });
    const response = await scene.chat({ stream: true });
    const text = await response.text();
    expect(text).toContain("upstream_unavailable");
    expect((await finalTrace(world.db, traceIdOf(response))).status).toBe(
      "error",
    );
  });
});
