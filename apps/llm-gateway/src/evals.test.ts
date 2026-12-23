import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Scorer } from "@repo/llm-core/contract";
import {
  datasetItems,
  datasets,
  evalResults,
  evalRuns,
  samples,
  traces,
} from "@repo/llm-core/schema";
import { and, eq } from "drizzle-orm";
import { seedPrompt, unique } from "./testing/database";
import { deadUrl, engineError } from "./testing/engine";
import {
  createWorld,
  type RunningGateway,
  type Scene,
  suite,
  untilQueued,
  userMessage,
  type World,
} from "./testing/harness";
import { pick } from "./testing/json";
import { gate, poll } from "./testing/poll";
import { answer } from "./testing/wire";

setDefaultTimeout(30_000);

type Item = Partial<typeof datasetItems.$inferInsert> & { say: string };

/** The GPU exporter's figures, under its own names. */
const GPU_METRICS = `# TYPE nvidia_smi_temperature_gpu gauge
nvidia_smi_temperature_gpu{uuid="gpu-0"} 61
# TYPE nvidia_smi_power_draw_watts gauge
nvidia_smi_power_draw_watts{uuid="gpu-0"} 142.5
# TYPE nvidia_smi_utilization_gpu_ratio gauge
nvidia_smi_utilization_gpu_ratio{uuid="gpu-0"} 0.87
# TYPE nvidia_smi_memory_used_bytes gauge
nvidia_smi_memory_used_bytes{uuid="gpu-0"} 1.6106127360e+10
# TYPE nvidia_smi_memory_total_bytes gauge
nvidia_smi_memory_total_bytes{uuid="gpu-0"} 2.5769803776e+10
`;

suite("eval runs", () => {
  let world: World;
  let gpu: ReturnType<typeof Bun.serve>;
  beforeAll(async () => {
    gpu = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response(GPU_METRICS),
    });
    world = await createWorld({
      background: true,
      gpuMetricsUrl: `http://127.0.0.1:${gpu.port}/metrics`,
    });
  });
  afterAll(async () => {
    await world?.close();
    await gpu?.stop(true);
  });

  const said = (body: Scene["engine"]["calls"][number]["body"]) => {
    const messages = body.messages;
    return Array.isArray(messages)
      ? String(pick(messages.at(-1), "content"))
      : "";
  };

  async function seedItems(items: Item[]) {
    const [dataset] = await world.db.orm
      .insert(datasets)
      .values({ name: unique("dataset") })
      .returning();
    if (!dataset) throw new Error("The dataset was not inserted");
    const base = Date.now() - 60_000;
    const rows = await world.db.orm
      .insert(datasetItems)
      .values(
        items.map(({ say, ...item }, index) => ({
          messages: [{ role: "user" as const, content: say }],
          createdAt: new Date(base + index * 1000),
          ...item,
          datasetId: dataset.id,
        })),
      )
      .returning();
    return { dataset, rows };
  }

  async function seedRun(
    scene: Scene,
    items: Item[],
    scorers: Scorer[],
    overrides: Partial<typeof evalRuns.$inferInsert> = {},
  ) {
    const { dataset, rows } = await seedItems(items);
    const [run] = await world.db.orm
      .insert(evalRuns)
      .values({
        name: "Run",
        datasetId: dataset.id,
        modelId: scene.model.id,
        scorers,
        total: items.length,
        ...overrides,
      })
      .returning();
    if (!run) throw new Error("The run was not inserted");
    return { run, items: rows };
  }

  async function wake(id: string, gateway: RunningGateway = world.gateway) {
    const response = await gateway.internal(`/internal/eval-runs/${id}/wake`, {
      method: "POST",
    });
    expect(response.status).toBe(202);
  }

  const readRun = async (id: string) => {
    const [run] = await world.db.orm
      .select()
      .from(evalRuns)
      .where(eq(evalRuns.id, id));
    if (!run) throw new Error("The run is gone");
    return run;
  };
  const results = (id: string) =>
    world.db.orm.select().from(evalResults).where(eq(evalResults.runId, id));
  const finished = (id: string) =>
    poll(
      "the run to finish",
      async () => {
        const run = await readRun(id);
        return run.finishedAt &&
          run.status !== "queued" &&
          run.status !== "running"
          ? run
          : null;
      },
      15_000,
    );

  test("score every item and average the labels", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) =>
      answer(call, { content: [said(call.body)] });
    const { run, items } = await seedRun(
      scene,
      [
        { say: "Hello", expected: "Hello" },
        { say: "hello", expected: "Hello" },
        { say: "Say Hello there", expected: "Hello" },
        { say: "4711", expected: "Hello" },
      ],
      [
        { kind: "exact", ignoreCase: false },
        { kind: "contains", ignoreCase: true },
        { kind: "regex", pattern: "^\\d+$" },
      ],
    );
    await wake(run.id);
    const done = await finished(run.id);
    expect(done).toMatchObject({
      status: "completed",
      total: 4,
      completed: 4,
      failed: 0,
      error: null,
    });
    expect(done.startedAt).toBeInstanceOf(Date);
    expect(done.summary).toEqual({ exact: 0.25, contains: 0.75, regex: 0.25 });

    const rows = await results(run.id);
    const byItem = new Map(rows.map((row) => [row.itemId, row]));
    const expected = [
      { exact: 1, contains: 1, regex: 0 },
      { exact: 0, contains: 1, regex: 0 },
      { exact: 0, contains: 1, regex: 0 },
      { exact: 0, contains: 0, regex: 1 },
    ];
    for (const [index, item] of items.entries()) {
      const row = byItem.get(item.id);
      expect(row?.scores).toEqual(expected[index] ?? {});
      expect(row?.output).toBe(item.messages[0]?.content ?? "");
      expect(row?.error).toBeNull();
      const [trace] = await world.db.orm
        .select()
        .from(traces)
        .where(eq(traces.id, row?.traceId ?? ""));
      expect(trace).toMatchObject({
        source: "eval",
        evalRunId: run.id,
        status: "ok",
        modelId: scene.model.id,
      });
    }
  });

  test("judge JSON by its meaning, not its spelling", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) =>
      answer(call, { content: [said(call.body)] });
    const { run, items } = await seedRun(
      scene,
      [
        { say: '{ "b": [1, 2], "a": 1 }', expected: '{"a":1,"b":[1,2]}' },
        { say: '{"a":1,"b":[2,1]}', expected: '{"a":1,"b":[1,2]}' },
        { say: "{a:1}", expected: '{"a":1}' },
      ],
      [{ kind: "json_valid" }, { kind: "json_equals" }],
    );
    await wake(run.id);
    await finished(run.id);
    const rows = await results(run.id);
    const scoresOf = (index: number) =>
      rows.find((row) => row.itemId === items[index]?.id)?.scores;
    expect(scoresOf(0)).toEqual({ json_valid: 1, json_equals: 1 });
    expect(scoresOf(1)).toEqual({ json_valid: 1, json_equals: 0 });
    expect(scoresOf(2)).toEqual({ json_valid: 0, json_equals: 0 });
  });

  test("tell repeated scorers apart and measure latency", async () => {
    const scene = await world.scene();
    scene.engine.script = async (call) => {
      await Bun.sleep(60);
      return answer(call, { content: ["Hello"] });
    };
    const { run } = await seedRun(
      scene,
      [{ say: "Hi", expected: "hello" }],
      [
        { kind: "exact", ignoreCase: false },
        { kind: "exact", ignoreCase: true },
        { kind: "max_latency", ms: 10 },
        { kind: "max_latency", ms: 60_000 },
      ],
    );
    await wake(run.id);
    const { summary } = await finished(run.id);
    const value = (kind: string, repeated: boolean) =>
      Object.entries(summary).find(([label]) =>
        repeated
          ? label.startsWith(kind) && label.endsWith("#2")
          : label === kind,
      )?.[1];
    expect(Object.keys(summary).length).toBe(4);
    expect(value("exact", false)).toBe(0);
    expect(value("exact", true)).toBe(1);
    expect(value("max_latency", false)).toBe(0);
    expect(value("max_latency", true)).toBe(1);
  });

  test("ask a judge for a score out of ten", async () => {
    const scene = await world.scene();
    const judge = await world.scene();
    scene.engine.script = (call) => answer(call, { content: ["A fine poem"] });
    judge.engine.script = (call) =>
      answer(call, {
        content: ['{"score": 7, "reason": "Rhymes, mostly"}'],
      });
    const criteria =
      "Is the poem any good, and does it rhyme all the way to the end?";
    const { run } = await seedRun(
      scene,
      [{ say: "Write a poem" }],
      [{ kind: "judge", criteria, modelId: judge.model.id }],
    );
    await wake(run.id);
    const done = await finished(run.id);
    const label = `judge: ${criteria.slice(0, 40)}`;
    expect(Object.keys(done.summary)).toEqual([label]);
    expect(done.summary[label]).toBeCloseTo(0.7, 9);
    const [row] = await results(run.id);
    expect(row?.scores[label]).toBeCloseTo(0.7, 9);
    expect(row?.comments[label]).toBe("Rhymes, mostly");
    expect(judge.engine.calls.length).toBe(1);
    const asked = judge.engine.calls[0]?.text ?? "";
    expect(asked).toContain("A fine poem");
    expect(asked).toContain(criteria);
  });

  test("never store a judge's score outside 0 to 1", async () => {
    const scene = await world.scene();
    const judge = await world.scene();
    const verdicts = [
      '{"score": 70, "reason": "Out of a hundred"}',
      '{"score": -3, "reason": "Awful"}',
      "I would rather not say",
      '{"score": "NaN"}',
    ];
    judge.engine.script = (call, index) =>
      answer(call, { content: [verdicts[index] ?? "{}"] });
    const { run } = await seedRun(
      scene,
      verdicts.map((say) => ({ say })),
      [{ kind: "judge", criteria: "Good?", modelId: judge.model.id }],
    );
    await wake(run.id);
    expect((await finished(run.id)).status).toBe("completed");
    for (const row of await results(run.id)) {
      for (const value of Object.values(row.scores)) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  test("go on past an item that fails", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) =>
      said(call.body) === "bad"
        ? engineError(500, "Boom")
        : answer(call, { content: [said(call.body)] });
    const { run, items } = await seedRun(
      scene,
      [
        { say: "good", expected: "good" },
        { say: "bad", expected: "bad" },
        { say: "wrong", expected: "right" },
      ],
      [{ kind: "exact", ignoreCase: false }],
    );
    await wake(run.id);
    const done = await finished(run.id);
    expect(done).toMatchObject({ status: "completed", failed: 1, total: 3 });
    // One of the two scored items; the failed one does not pull it down.
    expect(done.summary).toEqual({ exact: 0.5 });
    const rows = await results(run.id);
    expect(rows.length).toBe(3);
    const failed = rows.find((row) => row.itemId === items[1]?.id);
    expect(failed?.error).toBeTruthy();
    expect(failed?.scores).toEqual({});
  });

  test("fill a prompt with each item's variables", async () => {
    const scene = await world.scene({
      model: { defaultParams: { temperature: 0.1, top_p: 0.1, top_k: 1 } },
    });
    const prompt = await seedPrompt(
      world.db,
      [
        {
          messages: [{ role: "system", content: "Answer in {{language}}" }],
          params: { temperature: 0.5, top_p: 0.5 },
        },
        { messages: [{ role: "system", content: "Newer" }], params: {} },
      ],
      2,
    );
    const { run } = await seedRun(
      scene,
      [
        { say: "Hi", variables: { language: "Portuguese" } },
        { say: "Bye", variables: { language: "Turkish" } },
      ],
      [{ kind: "json_valid" }],
      { promptId: prompt.id, promptVersion: 1, params: { temperature: 0.9 } },
    );
    await wake(run.id);
    await finished(run.id);
    expect(scene.engine.calls.map((call) => call.body.messages)).toEqual(
      expect.arrayContaining([
        [
          { role: "system", content: "Answer in Portuguese" },
          userMessage("Hi"),
        ],
        [{ role: "system", content: "Answer in Turkish" }, userMessage("Bye")],
      ]),
    );
    for (const call of scene.engine.calls) {
      expect(call.body).toMatchObject({
        temperature: 0.9,
        top_p: 0.5,
        top_k: 1,
      });
    }
  });

  test("run one item at a time, behind every caller", async () => {
    const scene = await world.scene({ key: { priority: 0 } });
    const hold = gate();
    scene.engine.script = async (call, index) => {
      if (index === 0) await hold.opened;
      return answer(call);
    };
    const first = scene.chat({ messages: [userMessage("first")] });
    await poll("the first to run", () => scene.engine.active === 1);
    const { run } = await seedRun(
      scene,
      [{ say: "eval 1" }, { say: "eval 2" }],
      [{ kind: "json_valid" }],
    );
    await wake(run.id);
    await untilQueued(world.gateway, scene.model.id, 1);
    const caller = scene.chat({ messages: [userMessage("caller")] });
    await untilQueued(world.gateway, scene.model.id, 2);
    hold.open();
    await Promise.all([first, caller]);
    await finished(run.id);
    const order = scene.engine.calls.map((call) => said(call.body));
    expect(order.slice(0, 2)).toEqual(["first", "caller"]);
    expect(order.slice(2).sort()).toEqual(["eval 1", "eval 2"]);
  });

  test("do not use a model's spare places", async () => {
    const scene = await world.scene({ model: { concurrency: 8 } });
    scene.engine.script = async (call) => {
      await Bun.sleep(5);
      return answer(call);
    };
    const { run } = await seedRun(
      scene,
      Array.from({ length: 6 }, (_, i) => ({ say: `item ${i}` })),
      [{ kind: "json_valid" }],
    );
    await wake(run.id);
    await finished(run.id);
    expect(scene.engine.calls.length).toBe(6);
    expect(scene.engine.maxActive).toBe(1);
  });

  test("stop before the next item once cancelled", async () => {
    const scene = await world.scene();
    const hold = gate();
    scene.engine.script = async (call) => {
      await hold.opened;
      return answer(call);
    };
    const { run } = await seedRun(
      scene,
      [{ say: "1" }, { say: "2" }, { say: "3" }],
      [{ kind: "json_valid" }],
    );
    await wake(run.id);
    await poll("the first item", () => scene.engine.calls.length === 1);
    await world.db.orm
      .update(evalRuns)
      .set({ status: "cancelled" })
      .where(eq(evalRuns.id, run.id));
    hold.open();

    // A later run going through shows the worker has left this one.
    const next = await world.scene();
    const later = await seedRun(next, [{ say: "x" }], [{ kind: "json_valid" }]);
    await wake(later.run.id);
    await finished(later.run.id);
    expect(scene.engine.calls.length).toBe(1);
    expect((await readRun(run.id)).status).toBe("cancelled");
    expect((await results(run.id)).length).toBeLessThanOrEqual(1);
  });

  test("resume where a dead process left them", async () => {
    const scene = await world.scene();
    scene.engine.script = (call) =>
      answer(call, { content: [said(call.body)] });
    const { dataset, rows: items } = await seedItems([
      { say: "done", expected: "done" },
      { say: "second", expected: "no" },
      { say: "third", expected: "third" },
    ]);
    // In one transaction, so that no worker sees
    // the run before its first result is there.
    const run = await world.db.orm.transaction(async (tx) => {
      const [row] = await tx
        .insert(evalRuns)
        .values({
          name: "Abandoned",
          datasetId: dataset.id,
          modelId: scene.model.id,
          scorers: [{ kind: "exact", ignoreCase: false }],
          status: "running",
          startedAt: new Date(Date.now() - 600_000),
          createdAt: new Date(Date.now() - 600_000),
          total: 3,
          completed: 1,
        })
        .returning();
      if (!row) throw new Error("The run was not inserted");
      await tx.insert(evalResults).values({
        runId: row.id,
        itemId: items[0]?.id ?? "",
        output: "kept",
        scores: { exact: 1 },
      });
      return row;
    });
    await wake(run.id);
    const done = await finished(run.id);
    expect(done).toMatchObject({ status: "completed", completed: 3 });
    expect(done.summary.exact).toBeCloseTo(2 / 3, 9);
    expect(scene.engine.calls.map((call) => said(call.body)).sort()).toEqual([
      "second",
      "third",
    ]);
    const kept = await world.db.orm
      .select()
      .from(evalResults)
      .where(
        and(
          eq(evalResults.runId, run.id),
          eq(evalResults.itemId, items[0]?.id ?? ""),
        ),
      );
    expect(kept[0]?.output).toBe("kept");
  });

  test("are worked on by one of two gateways only", async () => {
    const second = await world.start();
    const scene = await world.scene({ model: { concurrency: 8 } });
    scene.engine.script = async (call) => {
      await Bun.sleep(20);
      return answer(call);
    };
    const { run } = await seedRun(
      scene,
      Array.from({ length: 5 }, (_, i) => ({ say: `item ${i}` })),
      [{ kind: "json_valid" }],
    );
    await Promise.all([wake(run.id), wake(run.id, second)]);
    await finished(run.id);
    expect(scene.engine.calls.map((call) => said(call.body)).sort()).toEqual([
      "item 0",
      "item 1",
      "item 2",
      "item 3",
      "item 4",
    ]);
    await second.stop();
  });

  // Last, so the 15 seconds between samples have mostly passed already.
  test("share the background with samples of engine and GPU", async () => {
    const up = await world.scene();
    const down = await world.scene({ model: { upstreamUrl: await deadUrl() } });
    const sampleOf = (modelId: string) =>
      poll(
        "a sample",
        async () => {
          const [row] = await world.db.orm
            .select()
            .from(samples)
            .where(eq(samples.modelId, modelId));
          return row;
        },
        18_000,
      );
    expect(await sampleOf(up.model.id)).toMatchObject({
      healthy: true,
      running: 0,
      queued: 0,
      promptTokensTotal: 4321,
      predictedTokensTotal: 987,
      gpuTemperature: 61,
      gpuPowerWatts: 142.5,
    });
    expect((await sampleOf(down.model.id)).healthy).toBe(false);
    const state = await world.gateway.state();
    const health = (id: string) => state.models.find((m) => m.id === id);
    expect(health(up.model.id)?.healthy).toBe(true);
    expect(health(up.model.id)?.checkedAt).toBeString();
    expect(health(down.model.id)?.healthy).toBe(false);
  });
});
