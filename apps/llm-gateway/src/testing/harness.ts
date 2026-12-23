import { describe, expect } from "bun:test";
import { type GatewayState, gatewayStateSchema } from "@repo/llm-core/contract";
import type { models } from "@repo/llm-core/schema";
import { createGateway, type Gateway, type GatewayOptions } from "../gateway";
import {
  createDatabase,
  databaseUrl,
  type SeededKey,
  seedKey,
  seedModel,
  type TestDatabase,
} from "./database";
import { type FakeEngine, startEngine } from "./engine";
import { type JsonObject, type JsonValue, parseJson } from "./json";
import { poll } from "./poll";

/** Skips a whole file when there is no database to run it against. */
export const suite = databaseUrl ? describe : describe.skip;

export const INTERNAL_TOKEN = "internal-token-5f0c1b7e9a";
export const METRICS_TOKEN = "metrics-token-2d8e4a6c13";
export const CONSOLE_URL = "https://console.example.test";
export const ENGINE_KEY_ENV = "ENGINE_API_KEY";
export const ENGINE_KEY = "engine-secret-91c7d2";
/** Long enough never to fire in a test that is not about keepalives. */
export const QUIET_MS = 30_000;

export interface RunningGateway {
  readonly gateway: Gateway;
  /** Served over HTTP the way `index.ts` does, so hang-ups are real. */
  readonly url: string;
  internal(path: string, init?: RequestInit): Promise<Response>;
  reload(): Promise<void>;
  state(): Promise<GatewayState>;
  stop(): Promise<void>;
}

export async function startGateway(
  db: TestDatabase,
  overrides: Partial<GatewayOptions> = {},
): Promise<RunningGateway> {
  const gateway = await createGateway({
    databaseUrl: db.url,
    internalToken: INTERNAL_TOKEN,
    metricsToken: METRICS_TOKEN,
    consoleUrl: CONSOLE_URL,
    version: "test",
    upstreamKeys: { [ENGINE_KEY_ENV]: ENGINE_KEY },
    keepaliveMs: QUIET_MS,
    background: false,
    ...overrides,
  });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: (request, self) =>
      gateway.fetch(request, { ip: self.requestIP(request)?.address ?? null }),
  });
  const url = `http://127.0.0.1:${server.port}`;
  let stopped: Promise<void> | undefined;

  const internal = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${INTERNAL_TOKEN}`);
    return fetch(`${url}${path}`, { ...init, headers });
  };
  return {
    gateway,
    url,
    internal,
    async reload() {
      const response = await internal("/internal/config/reload", {
        method: "POST",
      });
      expect(response.status).toBe(204);
    },
    async state() {
      const response = await internal("/internal/state");
      expect(response.status).toBe(200);
      return gatewayStateSchema.parse(parseJson(await response.text()));
    },
    stop() {
      const stopping = stopped ?? gateway.stop().then(() => server.stop(true));
      stopped = stopping;
      return stopping;
    },
  };
}

type Model = typeof models.$inferSelect;
export interface SendOptions {
  key?: SeededKey | null;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  gateway?: RunningGateway;
}

export interface Scene {
  /** Where the scene's gateway listens. */
  readonly url: string;
  readonly engine: FakeEngine;
  readonly model: Model;
  readonly key: SeededKey;
  post(
    path: string,
    body: JsonObject,
    options?: SendOptions,
  ): Promise<Response>;
  chat(fields?: JsonObject, options?: SendOptions): Promise<Response>;
  /** Adds a key next to the scene's own. */
  addKey(overrides?: Parameters<typeof seedKey>[1]): Promise<SeededKey>;
}

export interface World {
  readonly db: TestDatabase;
  readonly gateway: RunningGateway;
  start(overrides?: Partial<GatewayOptions>): Promise<RunningGateway>;
  /** A model with an engine and a queue of its own, and a key for it. */
  scene(options?: {
    model?: Partial<Omit<Parameters<typeof seedModel>[1], "id">>;
    key?: Parameters<typeof seedKey>[1];
    gateway?: RunningGateway;
  }): Promise<Scene>;
  close(): Promise<void>;
}

export const userMessage = (content: JsonValue): JsonObject => ({
  role: "user",
  content,
});

/** One per test file: a database, a gateway on it, and engines on demand. */
export async function createWorld(
  overrides: Partial<GatewayOptions> = {},
): Promise<World> {
  const db = await createDatabase();
  const gateways: RunningGateway[] = [];
  const engines: FakeEngine[] = [];
  const start = async (more: Partial<GatewayOptions> = {}) => {
    const started = await startGateway(db, { ...overrides, ...more });
    gateways.push(started);
    return started;
  };
  const close = async () => {
    await Promise.allSettled(gateways.map((g) => g.stop()));
    await Promise.allSettled(engines.map((e) => e.stop()));
    await db.drop();
  };
  let gateway: RunningGateway;
  try {
    gateway = await start();
  } catch (error) {
    await close();
    throw error;
  }

  return {
    db,
    gateway,
    start,
    close,
    async scene(options = {}) {
      const target = options.gateway ?? gateway;
      const engine = startEngine();
      engines.push(engine);
      const model = await seedModel(db, {
        upstreamUrl: engine.url,
        ...options.model,
      });
      const key = await seedKey(db, options.key);
      await target.reload();
      const post: Scene["post"] = (path, body, send = {}) => {
        const caller = send.key === undefined ? key : send.key;
        const headers = new Headers({
          "content-type": "application/json",
          ...send.headers,
        });
        if (caller && !headers.has("x-api-key")) {
          headers.set("authorization", `Bearer ${caller.secret}`);
        }
        return fetch(`${(send.gateway ?? target).url}${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: send.signal,
        });
      };
      return {
        url: target.url,
        engine,
        model,
        key,
        post,
        chat: (fields = {}, send) =>
          post(
            "/v1/chat/completions",
            { model: model.id, messages: [userMessage("Hi")], ...fields },
            send,
          ),
        async addKey(more) {
          const added = await seedKey(db, more);
          await target.reload();
          return added;
        },
      };
    },
  };
}

export async function bodyOf(response: Response): Promise<JsonValue> {
  return parseJson(await response.text());
}

export async function expectOpenAiError(
  response: Response,
  status: number,
  code: string,
): Promise<string> {
  const body = await bodyOf(response);
  expect(body).toEqual({
    error: {
      message: expect.any(String),
      type: expect.any(String),
      code,
      param: null,
    },
  });
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  return JSON.stringify(body);
}

export async function expectAnthropicError(
  response: Response,
  status: number,
): Promise<string> {
  const body = await bodyOf(response);
  expect(body).toEqual({
    type: "error",
    error: { type: expect.any(String), message: expect.any(String) },
  });
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  return JSON.stringify(body);
}

export function traceIdOf(response: Response): string {
  const id = response.headers.get("x-trace-id");
  if (!id) throw new Error("The response has no x-trace-id");
  return id;
}

/** Waits until the gateway reports this many requests of a model waiting. */
export async function untilQueued(
  gateway: RunningGateway,
  modelId: string,
  count: number,
): Promise<void> {
  await poll(`${count} queued requests`, async () => {
    const state = await gateway.state();
    return state.models.find((m) => m.id === modelId)?.queued === count;
  });
}

export async function metricsText(gateway: RunningGateway): Promise<string> {
  const response = await fetch(`${gateway.url}/metrics`, {
    headers: { authorization: `Bearer ${METRICS_TOKEN}` },
  });
  expect(response.status).toBe(200);
  return response.text();
}

export interface Sample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

export function parseMetrics(text: string): Sample[] {
  return text.split("\n").flatMap((line) => {
    if (line === "" || line.startsWith("#")) return [];
    const match =
      /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})? (\S+)(?: \d+)?$/.exec(line);
    if (!match) throw new Error(`Not a Prometheus sample: ${line}`);
    const labels: Record<string, string> = {};
    for (const [, name = "", value = ""] of (match[2] ?? "").matchAll(
      /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g,
    )) {
      labels[name] = value;
    }
    return [
      {
        name: match[1] ?? "",
        labels,
        value: match[3] === "+Inf" ? Infinity : Number(match[3]),
      },
    ];
  });
}

/** Sum of a metric's samples carrying all the given labels. */
export function metric(
  text: string,
  name: string,
  labels: Record<string, string> = {},
): number {
  return parseMetrics(text)
    .filter(
      (sample) =>
        sample.name === name &&
        Object.entries(labels).every(([k, v]) => sample.labels[k] === v),
    )
    .reduce((sum, sample) => sum + sample.value, 0);
}
