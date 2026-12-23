import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { generateKey } from "@repo/llm-core/keys";
import { apiKeys, models, settings, traces } from "@repo/llm-core/schema";
import { eq } from "drizzle-orm";
import {
  bodyOf,
  createWorld,
  expectAnthropicError,
  expectOpenAiError,
  INTERNAL_TOKEN,
  metric,
  metricsText,
  type Scene,
  suite,
  userMessage,
  type World,
} from "./testing/harness";
import { pick } from "./testing/json";
import { poll } from "./testing/poll";

setDefaultTimeout(20_000);

suite("keys", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const chatWith = (scene: Scene, headers: Record<string, string>) =>
    scene.chat({}, { key: null, headers });

  test("work as a bearer token and as x-api-key", async () => {
    const scene = await world.scene();
    const { secret } = scene.key;
    const bearer = await chatWith(scene, { authorization: `Bearer ${secret}` });
    const header = await chatWith(scene, { "x-api-key": secret });
    expect([bearer.status, header.status]).toEqual([200, 200]);
    expect(scene.engine.calls.length).toBe(2);
  });

  test("get one and the same 401 however they are unusable", async () => {
    const scene = await world.scene();
    const past = new Date(Date.now() - 1000);
    const disabled = await scene.addKey({ enabled: false });
    const revoked = await scene.addKey({ revokedAt: past });
    const expired = await scene.addKey({ expiresAt: past });
    const attempts: Record<string, string>[] = [
      {},
      { authorization: "" },
      { authorization: "Bearer" },
      { authorization: "Bearer nonsense" },
      { authorization: `Basic ${btoa(`user:${scene.key.secret}`)}` },
      { authorization: `Bearer ${scene.key.secret}x` },
      { authorization: `Bearer ${scene.key.secret.slice(0, 11)}` },
      { authorization: `Bearer ${generateKey().secret}` },
      { authorization: `Bearer ${INTERNAL_TOKEN}` },
      { "x-api-key": generateKey().secret },
      { "x-api-key": disabled.secret },
      { authorization: `Bearer ${disabled.secret}` },
      { authorization: `Bearer ${revoked.secret}` },
      { authorization: `Bearer ${expired.secret}` },
    ];
    const bodies = new Set<string>();
    for (const headers of attempts) {
      const response = await chatWith(scene, headers);
      bodies.add(await expectOpenAiError(response, 401, "invalid_api_key"));
    }
    expect(bodies.size).toBe(1);
    expect(scene.engine.calls.length).toBe(0);
  });

  test("are refused in Anthropic's shape on every messages route", async () => {
    const scene = await world.scene();
    const body = {
      model: scene.model.id,
      max_tokens: 10,
      messages: [userMessage("Hi")],
    };
    for (const path of ["/v1/messages", "/v1/messages/count_tokens"]) {
      const response = await scene.post(path, body, { key: null });
      await expectAnthropicError(response, 401);
    }
    expect(scene.engine.calls.length).toBe(0);
  });

  test("are required on every public route", async () => {
    const scene = await world.scene();
    const url = world.gateway.url;
    const posts = [
      "/v1/chat/completions",
      "/v1/completions",
      "/v1/responses",
      "/v1/traces/tr_000000000000000000000000/scores",
    ].map((path) => scene.post(path, { model: scene.model.id }, { key: null }));
    const gets = ["/v1/models", `/v1/models/${scene.model.id}`].map((path) =>
      fetch(`${url}${path}`),
    );
    for (const response of await Promise.all([...posts, ...gets])) {
      await expectOpenAiError(response, 401, "invalid_api_key");
    }
  });

  test("are checked before the body is", async () => {
    const response = await fetch(`${world.gateway.url}/v1/chat/completions`, {
      method: "POST",
      body: "not json",
    });
    await expectOpenAiError(response, 401, "invalid_api_key");
  });

  test("leave no trace but a count when refused", async () => {
    const scene = await world.scene({ key: { enabled: false } });
    const before = metric(
      await metricsText(world.gateway),
      "llms_auth_failures_total",
    );
    await scene.chat();
    await scene.chat();
    const after = metric(
      await metricsText(world.gateway),
      "llms_auth_failures_total",
    );
    expect(after - before).toBe(2);
    const rows = await world.db.orm
      .select()
      .from(traces)
      .where(eq(traces.modelId, scene.model.id));
    expect(rows).toEqual([]);
  });

  test("stop working the moment they expire, cached or not", async () => {
    const expiresAt = new Date(Date.now() + 1200);
    const scene = await world.scene({ key: { expiresAt } });
    expect((await scene.chat()).status).toBe(200);
    await Bun.sleep(expiresAt.getTime() - Date.now() + 20);
    await expectOpenAiError(await scene.chat(), 401, "invalid_api_key");
  });

  test("record when they were last used", async () => {
    const scene = await world.scene();
    const before = Date.now();
    await scene.chat();
    const used = await poll("last_used_at", async () => {
      const [row] = await world.db.orm
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.id, scene.key.id));
      return row?.lastUsedAt;
    });
    expect(used.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(used.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });
});

suite("models a key may use", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  test("are found by id and by alias", async () => {
    const scene = await world.scene({
      model: { aliases: ["gpt-local", "a/b"] },
    });
    for (const model of [scene.model.id, "gpt-local", "a/b"]) {
      expect((await scene.chat({ model })).status).toBe(200);
    }
    expect(scene.engine.calls.map((call) => call.body.model)).toEqual(
      Array(3).fill(scene.model.upstreamModel),
    );
  });

  test("do not include missing, disabled or forbidden ones", async () => {
    const allowed = await world.scene();
    const off = await world.scene({ model: { enabled: false } });
    const other = await world.scene({ model: { aliases: ["other-alias"] } });
    const limited = await allowed.addKey({ models: [allowed.model.id] });
    const chat = (model: string) => allowed.chat({ model }, { key: limited });

    expect((await chat(allowed.model.id)).status).toBe(200);
    for (const model of [
      "no-such-model",
      off.model.id,
      other.model.id,
      "other-alias",
    ]) {
      await expectOpenAiError(await chat(model), 404, "model_not_found");
    }
    expect(off.engine.calls.length + other.engine.calls.length).toBe(0);
  });

  test("allow the aliases of an allowed model", async () => {
    const scene = await world.scene({ model: { aliases: ["mine"] } });
    const key = await scene.addKey({ models: [scene.model.id] });
    expect((await scene.chat({ model: "mine" }, { key })).status).toBe(200);
  });

  test("are what the model list shows", async () => {
    const mine = await world.scene();
    const other = await world.scene();
    const off = await world.scene({ model: { enabled: false } });
    const narrow = await mine.addKey({ models: [mine.model.id, off.model.id] });
    const get = (path: string, secret: string) =>
      fetch(`${world.gateway.url}${path}`, {
        headers: { authorization: `Bearer ${secret}` },
      });
    const ids = async (secret: string) => {
      const body = await bodyOf(await get("/v1/models", secret));
      expect(pick(body, "object")).toBe("list");
      const data = pick(body, "data");
      return Array.isArray(data) ? data.map((model) => pick(model, "id")) : [];
    };

    expect(await ids(narrow.secret)).toEqual([mine.model.id]);
    const open = await ids(mine.key.secret);
    expect(open).toContain(mine.model.id);
    expect(open).toContain(other.model.id);
    expect(open).not.toContain(off.model.id);

    const one = await get(`/v1/models/${mine.model.id}`, narrow.secret);
    expect(one.status).toBe(200);
    const shown = await bodyOf(one);
    expect(pick(shown, "id")).toBe(mine.model.id);
    expect(pick(shown, "object")).toBe("model");
    // Where and how the engine runs is nobody's business.
    expect(JSON.stringify(shown)).not.toContain(mine.engine.url);
    for (const id of [other.model.id, off.model.id, "missing"]) {
      await expectOpenAiError(
        await get(`/v1/models/${id}`, narrow.secret),
        404,
        "model_not_found",
      );
    }
  });
});

suite("cached configuration", () => {
  let world: World;
  beforeAll(async () => {
    world = await createWorld();
  });
  afterAll(() => world?.close());

  const revoke = (id: string) =>
    world.db.orm
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(eq(apiKeys.id, id));

  test("is dropped at once by a reload", async () => {
    const scene = await world.scene();
    expect((await scene.chat()).status).toBe(200);
    await revoke(scene.key.id);
    await world.gateway.reload();
    await expectOpenAiError(await scene.chat(), 401, "invalid_api_key");
  });

  test("outlives a change by 5 seconds at most", async () => {
    const revoked = await world.scene();
    const removed = await world.scene();
    expect((await revoked.chat()).status).toBe(200);
    expect((await removed.chat()).status).toBe(200);
    await revoke(revoked.key.id);
    await world.db.orm
      .update(models)
      .set({ enabled: false })
      .where(eq(models.id, removed.model.id));
    const changed = Date.now();
    await poll(
      "the revoked key to be refused",
      async () => (await revoked.chat()).status === 401,
      8000,
    );
    await poll(
      "the disabled model to be refused",
      async () => (await removed.chat()).status === 404,
      8000,
    );
    // Half a second of grace for the polling itself.
    expect(Date.now() - changed).toBeLessThanOrEqual(5500);
  });

  test("pauses new requests when the settings say so", async () => {
    const scene = await world.scene();
    await world.db.orm.update(settings).set({ paused: true });
    await world.gateway.reload();
    await expectOpenAiError(await scene.chat(), 503, "paused");
    expect(scene.engine.calls.length).toBe(0);
    await world.db.orm.update(settings).set({ paused: false });
    await world.gateway.reload();
    expect((await scene.chat()).status).toBe(200);
  });
});
