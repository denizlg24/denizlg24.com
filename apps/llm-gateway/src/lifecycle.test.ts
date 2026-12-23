import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { settings, traces } from "@repo/llm-core/schema";
import { eq } from "drizzle-orm";
import { finalTrace, readTrace } from "./testing/database";
import { send, sse, wait } from "./testing/engine";
import {
  createWorld,
  metric,
  metricsText,
  suite,
  traceIdOf,
  untilQueued,
  type World,
} from "./testing/harness";
import { gate, poll, within } from "./testing/poll";
import { SseReader } from "./testing/sse";
import { answer, streamEvents } from "./testing/wire";

setDefaultTimeout(20_000);

suite("a gateway's life", () => {
  const worlds: World[] = [];
  const createOwnWorld = async () => {
    const world = await createWorld();
    worlds.push(world);
    return world;
  };
  afterEach(async () => {
    await Promise.all(worlds.splice(0).map((world) => world.close()));
  });

  test("starts on an empty database, several at once", async () => {
    const world = await createOwnWorld();
    await world.gateway.stop();
    await world.db.pool.query(
      "DROP SCHEMA public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE",
    );
    await Promise.all([world.start(), world.start(), world.start()]);
    const rows = await world.db.orm.select().from(settings);
    expect(rows.map((row) => [row.id, row.paused])).toEqual([[1, false]]);
  });

  test("keeps the settings it finds", async () => {
    const world = await createOwnWorld();
    await world.db.orm
      .update(settings)
      .set({ paused: true, payloadRetentionDays: 7 });
    await world.gateway.stop();
    await world.start();
    const [row] = await world.db.orm.select().from(settings);
    expect(row).toMatchObject({ paused: true, payloadRetentionDays: 7 });
  });

  test("closes what a dead process left, and only that", async () => {
    const world = await createOwnWorld();
    await world.gateway.stop();
    const row = (
      id: string,
      status: "queued" | "running" | "ok",
      age: number,
    ) => ({
      id: `tr_${id.padStart(24, "0")}`,
      keyName: "someone",
      modelId: "some-model",
      endpoint: "chat.completions" as const,
      status,
      startedAt: new Date(Date.now() - age * 1000),
    });
    const rows = [
      row("1", "queued", 60),
      row("2", "running", 3600),
      row("3", "running", 2),
      row("4", "ok", 3600),
    ];
    await world.db.orm.insert(traces).values(rows);
    await world.start();
    const read = (index: number) => readTrace(world.db, rows[index]?.id ?? "");
    for (const index of [0, 1]) {
      const trace = await read(index);
      expect(trace).toMatchObject({
        status: "error",
        errorType: "gateway_restarted",
      });
      expect(trace?.finishedAt).toBeInstanceOf(Date);
    }
    expect((await read(2))?.status).toBe("running");
    expect(await read(3)).toMatchObject({ status: "ok", errorType: null });
  });

  test("leaves the requests of a live gateway alone", async () => {
    const world = await createOwnWorld();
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
    const response = await scene.chat({ stream: true });
    const reader = new SseReader(response);
    await reader.until("Hello");
    const id = traceIdOf(response);
    await poll("the trace to run", async () => {
      return (await readTrace(world.db, id))?.status === "running";
    });
    // As if it had been running for a minute when the release came.
    await world.db.orm
      .update(traces)
      .set({ startedAt: new Date(Date.now() - 60_000) })
      .where(eq(traces.id, id));
    await world.start();
    expect(await readTrace(world.db, id)).toMatchObject({
      status: "running",
      errorType: null,
    });
    hold.open();
    await reader.finish();
    expect((await finalTrace(world.db, id)).status).toBe("ok");
  });

  test("ends running and queued requests when it stops", async () => {
    const world = await createOwnWorld();
    const scene = await world.scene();
    const never = gate();
    scene.engine.script = (call) =>
      sse([send(streamEvents(call).slice(0, 2).join("")), wait(never.opened)]);
    const response = await scene.chat({ stream: true });
    const reader = new SseReader(response);
    await reader.until("Hello");
    const queued = scene.chat().then(
      (r) => r.text(),
      () => null,
    );
    await untilQueued(world.gateway, scene.model.id, 1);
    await within("stop()", world.gateway.gateway.stop(), 10_000);
    const rows = await world.db.orm.select().from(traces);
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(["queued", "running", "ok"]).not.toContain(row.status);
      expect(row.finishedAt).toBeInstanceOf(Date);
    }
    await poll(
      "the engine to be told",
      () => scene.engine.calls[0]?.disconnected,
    );
    expect(scene.engine.calls.length).toBe(1);
    await within(
      "the stream to end",
      reader.finish().catch(() => null),
    );
    await within("the queued caller's answer", queued);
    never.open();
  });

  test("answers although its traces cannot be written", async () => {
    const world = await createOwnWorld();
    const scene = await world.scene();
    await world.db.pool.query("ALTER TABLE traces RENAME TO traces_gone");
    const whole = await scene.chat();
    expect(whole.status).toBe(200);
    expect(await whole.text()).toContain("Hello world");
    const reader = new SseReader(await scene.chat({ stream: true }));
    await reader.finish();
    expect(reader.events.at(-1)?.data).toBe("[DONE]");
    await poll("the failures to be counted", async () => {
      const text = await metricsText(world.gateway);
      return metric(text, "llms_trace_write_failures_total") > 0;
    });
  });

  test("outlives its database and says so", async () => {
    const world = await createOwnWorld();
    const scene = await world.scene();
    scene.engine.script = (call) => answer(call);
    expect((await scene.chat()).status).toBe(200);
    expect((await fetch(`${world.gateway.url}/healthz`)).status).toBe(200);
    // Cuts every connection the gateway holds, then the database is gone.
    await world.db.drop();
    const status = await within(
      "a health answer",
      fetch(`${world.gateway.url}/healthz`).then((r) => r.status),
      15_000,
    );
    expect(status).toBeGreaterThanOrEqual(500);
  });
});
