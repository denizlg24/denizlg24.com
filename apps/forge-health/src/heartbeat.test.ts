import { describe, expect, it } from "bun:test";
import type { ForgeHostPressure } from "@repo/schemas/cloud";

import { createHeartbeat, HEARTBEAT_TIMEOUT_MS } from "./heartbeat";
import type { HostReader } from "./host";
import type { FetchLike, Probe } from "./probes";
import { HealthSampler } from "./sampler";
import type { ProbeOutcome } from "./verdict";

const URL_ = "https://uptime.betterstack.com/api/v1/heartbeat/abc123";

interface Call {
  url: string;
  method: string;
  signal: AbortSignal | null;
}

function recording(
  respond: (signal: AbortSignal | null) => Promise<Response>,
): {
  fetch: FetchLike;
  calls: Call[];
} {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (input, init) => {
      const signal = init?.signal ?? null;
      calls.push({
        url: input,
        method: (init?.method ?? "GET").toUpperCase(),
        signal,
      });
      return respond(signal);
    },
  };
}

function flush(): Promise<void> {
  return new Promise((done) => setTimeout(done, 10));
}

describe("createHeartbeat", () => {
  it("GETs the heartbeat URL once per beat", async () => {
    const fake = recording(async () => new Response("ok"));
    const beat = createHeartbeat(URL_, fake.fetch);
    beat();
    await flush();
    expect(fake.calls.map((call) => [call.url, call.method])).toEqual([
      [URL_, "GET"],
    ]);
  });

  it("returns without waiting for the request", () => {
    const fake = recording(() => new Promise<Response>(() => {}));
    const beat = createHeartbeat(URL_, fake.fetch);
    expect(beat()).toBeUndefined();
    expect(fake.calls.length).toBe(1);
  });

  it("bounds the request with an abort signal", async () => {
    const fake = recording(() => new Promise<Response>(() => {}));
    createHeartbeat(URL_, fake.fetch)();
    await flush();
    const signal = fake.calls[0]?.signal ?? null;
    expect(signal).not.toBeNull();
    expect(signal?.aborted).toBe(false);
  });

  it(
    "aborts a hung request after the heartbeat timeout",
    async () => {
      const fake = recording(() => new Promise<Response>(() => {}));
      createHeartbeat(URL_, fake.fetch, () => undefined)();
      await new Promise((done) => setTimeout(done, HEARTBEAT_TIMEOUT_MS + 300));
      expect(fake.calls[0]?.signal?.aborted).toBe(true);
    },
    HEARTBEAT_TIMEOUT_MS + 3_000,
  );

  it("routes a rejected request to onError instead of throwing", async () => {
    const errors: unknown[] = [];
    const beat = createHeartbeat(
      URL_,
      async () => {
        throw new TypeError("Unable to connect");
      },
      (error) => errors.push(error),
    );
    expect(() => beat()).not.toThrow();
    await flush();
    expect(errors.length).toBe(1);
  });

  it("does not throw when the fetch throws synchronously", async () => {
    const errors: unknown[] = [];
    const beat = createHeartbeat(
      URL_,
      () => {
        throw new TypeError("bad URL");
      },
      (error) => errors.push(error),
    );
    expect(() => beat()).not.toThrow();
    await flush();
    expect(errors.length).toBe(1);
  });

  it("does nothing with an undefined URL", async () => {
    const fake = recording(async () => new Response("ok"));
    const beat = createHeartbeat(undefined, fake.fetch);
    expect(() => beat()).not.toThrow();
    await flush();
    expect(fake.calls).toEqual([]);
  });

  it("does nothing with no URL", async () => {
    const fake = recording(async () => new Response("ok"));
    const beat = createHeartbeat("", fake.fetch);
    expect(() => beat()).not.toThrow();
    await flush();
    expect(fake.calls).toEqual([]);
  });
});

const OK: ProbeOutcome = { kind: "ok", latencyMs: 10 };
const okProbe: Probe = async () => OK;
const CALM: ForgeHostPressure = {
  cpu: { some: 1, full: null },
  memory: { some: 0, full: 0 },
  io: { some: 0, full: 0 },
};
const readHost: HostReader = async () => ({
  pressure: CALM,
  memory: { totalMb: 16384, availableMb: 8192 },
  load: { one: 0.5, five: 0.4, fifteen: 0.3 },
});

describe("heartbeat on the host sampler", () => {
  it("beats once after a completed host sample", async () => {
    const fake = recording(async () => new Response("ok"));
    const sampler = new HealthSampler({
      probes: { docker: okProbe, agent: okProbe },
      readHost,
      sampleIntervalMs: 10_000,
      onSampled: createHeartbeat(URL_, fake.fetch),
    });
    expect(await sampler.tick()).toBe(true);
    await flush();
    expect(fake.calls.length).toBe(1);
  });

  it("never fails the sample when the heartbeat fails", async () => {
    const sampler = new HealthSampler({
      probes: { docker: okProbe, agent: okProbe },
      readHost,
      sampleIntervalMs: 10_000,
      onSampled: createHeartbeat(
        URL_,
        () => {
          throw new TypeError("Unable to connect");
        },
        () => undefined,
      ),
    });
    expect(await sampler.tick()).toBe(true);
    expect(sampler.snapshot().status).toBe("ok");
  });
});
