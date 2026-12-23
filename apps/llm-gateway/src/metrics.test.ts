import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { finalTracesOf } from "./testing/database";
import { engineError } from "./testing/engine";
import {
  createWorld,
  INTERNAL_TOKEN,
  METRICS_TOKEN,
  metric,
  metricsText,
  parseMetrics,
  suite,
  untilQueued,
  type World,
} from "./testing/harness";
import { gate, poll } from "./testing/poll";
import { answer } from "./testing/wire";

setDefaultTimeout(20_000);

suite("metrics", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test("need their own token", async () => {
    const scene = await world.scene();
    const closed = await world.start({ metricsToken: undefined });
    const tokens = [
      undefined,
      "",
      `${METRICS_TOKEN}x`,
      INTERNAL_TOKEN,
      scene.key.secret,
      "undefined",
    ];
    for (const token of tokens) {
      for (const url of [world.gateway.url, closed.url]) {
        const response = await fetch(`${url}/metrics`, {
          headers:
            token === undefined ? {} : { authorization: `Bearer ${token}` },
        });
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
        expect(await response.text()).not.toContain("llms_");
      }
    }
  });

  test("count requests by model, endpoint and outcome", async () => {
    const scene = await world.scene({ key: { requestsPerDay: 3 } });
    scene.engine.script = (call, index) =>
      index === 2 ? engineError(500, "Broken") : answer(call);
    for (let i = 0; i < 4; i += 1) await (await scene.chat()).text();
    const traces = await finalTracesOf(world.db, scene.key.id, 4);
    expect(traces.length).toBe(4);
    const text = await metricsText(world.gateway);
    const requests = (status: string) =>
      metric(text, "llms_requests_total", {
        model: scene.model.id,
        endpoint: "chat.completions",
        status,
      });
    expect([requests("ok"), requests("error"), requests("rejected")]).toEqual([
      2, 1, 1,
    ]);
    const tokens = parseMetrics(text).filter(
      (sample) =>
        sample.name === "llms_tokens_total" &&
        sample.labels.model === scene.model.id,
    );
    expect(tokens.length).toBeGreaterThan(0);
    for (const sample of tokens) {
      expect(sample.labels.type).toBeTruthy();
    }
    // Seven completion tokens for each of the two that were answered.
    expect(tokens.map((sample) => sample.value)).toContain(14);
  });

  test("never name a key", async () => {
    const scene = await world.scene();
    await (await scene.chat()).text();
    await finalTracesOf(world.db, scene.key.id, 1);
    const text = await metricsText(world.gateway);
    for (const hidden of [
      scene.key.name,
      scene.key.id,
      scene.key.secret.slice(0, 11),
    ]) {
      expect(text).not.toContain(hidden);
    }
  });

  test("time requests, first tokens and queueing as histograms", async () => {
    const scene = await world.scene();
    await (await scene.chat({ stream: true })).text();
    await finalTracesOf(world.db, scene.key.id, 1);
    const text = await metricsText(world.gateway);
    for (const name of [
      "llms_request_duration_seconds",
      "llms_time_to_first_token_seconds",
      "llms_queue_wait_seconds",
    ]) {
      expect(text).toContain(`# TYPE ${name} histogram`);
      expect(metric(text, `${name}_count`)).toBeGreaterThan(0);
      expect(metric(text, `${name}_bucket`, { le: "+Inf" })).toBe(
        metric(text, `${name}_count`),
      );
      // Seconds, not milliseconds: everything so far took well under a minute.
      expect(metric(text, `${name}_sum`)).toBeLessThan(60);
      const series = new Map<string, number[]>();
      for (const sample of parseMetrics(text)) {
        if (sample.name !== `${name}_bucket`) continue;
        const { le, ...labels } = sample.labels;
        const id = JSON.stringify(labels);
        series.set(id, [...(series.get(id) ?? []), sample.value]);
      }
      for (const counts of series.values()) {
        expect(counts).toEqual([...counts].sort((a, b) => a - b));
      }
    }
  });

  test("show what runs and waits right now", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const pending = [scene.chat(), scene.chat(), scene.chat()];
    await untilQueued(world.gateway, scene.model.id, 2);
    const busy = await metricsText(world.gateway);
    const model = { model: scene.model.id };
    expect(metric(busy, "llms_running", model)).toBe(1);
    expect(metric(busy, "llms_queued", model)).toBe(2);
    hold.open();
    await Promise.all(pending);
    await poll("the gauges to fall", async () => {
      const idle = await metricsText(world.gateway);
      return (
        metric(idle, "llms_running", model) === 0 &&
        metric(idle, "llms_queued", model) === 0
      );
    });
  });

  test("declare everything they promise", async () => {
    const text = await metricsText(world.gateway);
    for (const name of [
      "llms_requests_total",
      "llms_tokens_total",
      "llms_running",
      "llms_queued",
      "llms_upstream_up",
      "llms_auth_failures_total",
      "llms_trace_write_failures_total",
    ]) {
      expect(text).toContain(`# TYPE ${name} `);
    }
  });
});
