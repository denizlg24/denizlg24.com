import { describe, expect, it } from "bun:test";
import { type ForgeHostPressure, forgeHealthSchema } from "@repo/schemas/cloud";
import type { ForgeHealthConfig } from "./config";
import type { HostReader, HostReading } from "./host";
import {
  createProbes,
  type FetchLike,
  type Probe,
  type ProbeSet,
} from "./probes";
import { HealthSampler } from "./sampler";
import {
  DOCKER_UNAVAILABLE_AGENT,
  MEMORY_UNAVAILABLE_AGENT,
} from "./testing/agent-health";
import type { ProbeOutcome } from "./verdict";

const INTERVAL = 10_000;
const START = Date.UTC(2026, 11, 10, 12, 0, 0);

const CALM: ForgeHostPressure = {
  cpu: { some: 1, full: null },
  memory: { some: 0, full: 0 },
  io: { some: 0.5, full: 0.1 },
};

const MEMORY_PRESSURED: ForgeHostPressure = {
  cpu: { some: 5, full: null },
  memory: { some: 40, full: 12 },
  io: { some: 1, full: 0.5 },
};

function host(pressure: ForgeHostPressure): HostReader {
  const reading: HostReading = {
    pressure,
    memory: { totalMb: 16384, availableMb: 8192 },
    load: { one: 0.5, five: 0.4, fifteen: 0.3 },
  };
  return async () => reading;
}

function fixed(outcome: ProbeOutcome): Probe {
  return async () => outcome;
}

function scripted(outcomes: ProbeOutcome[]): Probe {
  let index = 0;
  return async () => {
    const outcome = outcomes[Math.min(index, outcomes.length - 1)];
    index += 1;
    if (!outcome) throw new Error("no scripted outcome");
    return outcome;
  };
}

const OK: ProbeOutcome = { kind: "ok", latencyMs: 40 };
const HARD: ProbeOutcome = { kind: "hard", latencyMs: 2, message: "HTTP 500" };
const TIMEOUT: ProbeOutcome = { kind: "timeout", latencyMs: 8000 };

function makeSampler(
  probes: ProbeSet,
  pressure: ForgeHostPressure = CALM,
): { sampler: HealthSampler; clock: { now: number } } {
  const clock = { now: START };
  const sampler = new HealthSampler({
    probes,
    readHost: host(pressure),
    sampleIntervalMs: INTERVAL,
    now: () => clock.now,
  });
  return { sampler, clock };
}

describe("HealthSampler", () => {
  it("reports starting before any tick", () => {
    const { sampler } = makeSampler({ docker: fixed(OK), agent: fixed(OK) });
    const snapshot = sampler.snapshot();
    expect(snapshot.status).toBe("starting");
    expect(snapshot.sampledAt).toBeNull();
    expect(forgeHealthSchema.safeParse(snapshot).success).toBe(true);
  });

  it("records the sample time and each check after a tick", async () => {
    const { sampler } = makeSampler({
      docker: fixed({ kind: "ok", latencyMs: 12 }),
      agent: fixed({ kind: "ok", latencyMs: 340 }),
    });
    expect(await sampler.tick()).toBe(true);
    const snapshot = sampler.snapshot();
    const sampledAt = new Date(START).toISOString();
    expect(forgeHealthSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot.status).toBe("ok");
    expect(snapshot.sampledAt).toBe(sampledAt);
    expect(snapshot.checks.docker.status).toBe("ok");
    expect(snapshot.checks.docker.latencyMs).toBe(12);
    expect(snapshot.checks.docker.consecutiveFailures).toBe(0);
    expect(snapshot.checks.docker.lastOkAt).toBe(sampledAt);
    expect(snapshot.checks.agent.latencyMs).toBe(340);
    expect(snapshot.checks.agent.lastOkAt).toBe(sampledAt);
  });

  it("carries the host reading into the snapshot", async () => {
    const { sampler } = makeSampler({ docker: fixed(OK), agent: fixed(OK) });
    await sampler.tick();
    const snapshot = sampler.snapshot();
    expect(snapshot.pressure).toEqual(CALM);
    expect(snapshot.memory).toEqual({ totalMb: 16384, availableMb: 8192 });
    expect(snapshot.load).toEqual({ one: 0.5, five: 0.4, fifteen: 0.3 });
  });

  it("omits edge and tunnel when they are not configured", async () => {
    const { sampler } = makeSampler({ docker: fixed(OK), agent: fixed(OK) });
    await sampler.tick();
    const { checks } = sampler.snapshot();
    expect(checks.edge).toBeUndefined();
    expect(checks.tunnel).toBeUndefined();
  });

  it("includes edge and tunnel when they are configured", async () => {
    const { sampler } = makeSampler({
      docker: fixed(OK),
      agent: fixed(OK),
      edge: fixed(OK),
      tunnel: fixed(HARD),
    });
    await sampler.tick();
    const snapshot = sampler.snapshot();
    expect(snapshot.checks.edge?.status).toBe("ok");
    expect(snapshot.checks.tunnel?.status).toBe("degraded");
    expect(snapshot.checks.tunnel?.consecutiveFailures).toBe(1);
    expect(snapshot.status).toBe("degraded");
    expect(forgeHealthSchema.safeParse(snapshot).success).toBe(true);
  });

  it("marks a success over the budget as slow and the host degraded", async () => {
    const { sampler } = makeSampler({
      docker: fixed({ kind: "ok", latencyMs: 2_500 }),
      agent: fixed(OK),
    });
    await sampler.tick();
    const snapshot = sampler.snapshot();
    expect(snapshot.checks.docker.status).toBe("slow");
    expect(snapshot.status).toBe("degraded");
  });

  it("skips a tick while the previous one runs and counts the overrun", async () => {
    let release: (outcome: ProbeOutcome) => void = () => {};
    let calls = 0;
    const docker: Probe = () => {
      calls += 1;
      if (calls === 1) {
        return new Promise<ProbeOutcome>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(OK);
    };
    const { sampler } = makeSampler({ docker, agent: fixed(OK) });

    const first = sampler.tick();
    expect(await sampler.tick()).toBe(false);
    expect(sampler.snapshot().overruns).toBe(1);
    expect(calls).toBe(1);

    release(OK);
    expect(await first).toBe(true);
    expect(sampler.snapshot().overruns).toBe(1);
    expect(sampler.snapshot().status).toBe("ok");

    expect(await sampler.tick()).toBe(true);
    expect(sampler.snapshot().overruns).toBe(1);
  });

  it("counts consecutive failures across ticks and resets on success", async () => {
    const { sampler, clock } = makeSampler({
      docker: fixed(OK),
      agent: scripted([OK, HARD, HARD, OK]),
    });
    const firstOk = new Date(START).toISOString();

    await sampler.tick();
    expect(sampler.snapshot().checks.agent.consecutiveFailures).toBe(0);

    clock.now += INTERVAL;
    await sampler.tick();
    expect(sampler.snapshot().checks.agent.consecutiveFailures).toBe(1);
    expect(sampler.snapshot().checks.agent.lastOkAt).toBe(firstOk);

    clock.now += INTERVAL;
    await sampler.tick();
    const failing = sampler.snapshot().checks.agent;
    expect(failing.consecutiveFailures).toBe(2);
    expect(failing.status).toBe("degraded");
    expect(failing.lastOkAt).toBe(firstOk);
    expect(failing.message).not.toBeNull();

    clock.now += INTERVAL;
    await sampler.tick();
    const recovered = sampler.snapshot().checks.agent;
    expect(recovered.consecutiveFailures).toBe(0);
    expect(recovered.status).toBe("ok");
    expect(recovered.lastOkAt).toBe(new Date(clock.now).toISOString());
  });

  it("leaves lastOkAt null for a check that never succeeded", async () => {
    const { sampler } = makeSampler({ docker: fixed(HARD), agent: fixed(OK) });
    await sampler.tick();
    expect(sampler.snapshot().checks.docker.lastOkAt).toBeNull();
  });

  it("goes down only at the sixth pressured timeout", async () => {
    const { sampler, clock } = makeSampler(
      { docker: fixed(OK), agent: fixed(TIMEOUT) },
      MEMORY_PRESSURED,
    );
    for (let tick = 1; tick <= 5; tick++) {
      await sampler.tick();
      expect(sampler.snapshot().status).toBe("degraded");
      clock.now += INTERVAL;
    }
    await sampler.tick();
    expect(sampler.snapshot().status).toBe("down");
    expect(sampler.snapshot().checks.agent.consecutiveFailures).toBe(6);
  });

  it("goes down at the third timeout on a calm host", async () => {
    const { sampler, clock } = makeSampler(
      { docker: fixed(OK), agent: fixed(TIMEOUT) },
      CALM,
    );
    for (let tick = 1; tick <= 2; tick++) {
      await sampler.tick();
      expect(sampler.snapshot().status).toBe("degraded");
      clock.now += INTERVAL;
    }
    await sampler.tick();
    expect(sampler.snapshot().status).toBe("down");
  });

  it("stays degraded when only the edge is down", async () => {
    const { sampler, clock } = makeSampler({
      docker: fixed(OK),
      agent: fixed(OK),
      edge: fixed(HARD),
    });
    for (let tick = 1; tick <= 3; tick++) {
      await sampler.tick();
      clock.now += INTERVAL;
    }
    const snapshot = sampler.snapshot();
    expect(snapshot.checks.edge?.status).toBe("down");
    expect(snapshot.status).toBe("degraded");
  });

  it("reads a sample older than three intervals as degraded", async () => {
    const { sampler, clock } = makeSampler({
      docker: fixed(OK),
      agent: fixed(OK),
    });
    await sampler.tick();
    clock.now += 3 * INTERVAL + 1;
    const snapshot = sampler.snapshot();
    expect(snapshot.status).toBe("degraded");
    expect(snapshot.ageMs).toBe(3 * INTERVAL + 1);
  });

  it("reads pressure as the maximum of the readings before and after the probes", async () => {
    let reads = 0;
    const lowThenHigh: HostReader = async () => {
      reads += 1;
      return {
        pressure: reads % 2 === 1 ? CALM : MEMORY_PRESSURED,
        memory: null,
        load: null,
      };
    };
    const clock = { now: START };
    const sampler = new HealthSampler({
      probes: { docker: fixed(OK), agent: fixed(TIMEOUT) },
      readHost: lowThenHigh,
      sampleIntervalMs: INTERVAL,
      now: () => clock.now,
    });
    for (let tick = 1; tick <= 5; tick++) {
      await sampler.tick();
      expect(sampler.snapshot().status).toBe("degraded");
      clock.now += INTERVAL;
    }
    await sampler.tick();
    expect(sampler.snapshot().status).toBe("down");
  });

  it("counts pressure seen only before the probes", async () => {
    let reads = 0;
    const highThenLow: HostReader = async () => {
      reads += 1;
      return {
        pressure: reads % 2 === 1 ? MEMORY_PRESSURED : CALM,
        memory: null,
        load: null,
      };
    };
    const clock = { now: START };
    const sampler = new HealthSampler({
      probes: { docker: fixed(OK), agent: fixed(TIMEOUT) },
      readHost: highThenLow,
      sampleIntervalMs: INTERVAL,
      now: () => clock.now,
    });
    for (let tick = 1; tick <= 3; tick++) {
      await sampler.tick();
      clock.now += INTERVAL;
    }
    expect(sampler.snapshot().status).toBe("degraded");
  });

  it("never reports a negative age when the clock steps backwards", async () => {
    const { sampler, clock } = makeSampler({
      docker: fixed(OK),
      agent: fixed(OK),
    });
    await sampler.tick();
    clock.now -= 5_000;
    const snapshot = sampler.snapshot();
    expect(snapshot.ageMs).not.toBeNull();
    expect(snapshot.ageMs ?? -1).toBeGreaterThanOrEqual(0);
    expect(forgeHealthSchema.safeParse(snapshot).success).toBe(true);
  });
});

const PROBE_CONFIG: ForgeHealthConfig = {
  host: "127.0.0.1",
  port: 4011,
  agentHealthUrl: "http://127.0.0.1:4010/healthz",
  dockerSocket: "/var/run/docker.sock",
  edgeUrl: null,
  tunnelReadyUrl: null,
  sampleIntervalMs: INTERVAL,
};

function agentAnswering(body: unknown, status = 200): FetchLike {
  return async (input, init) => {
    if (init?.unix !== undefined || input.endsWith("/_ping")) {
      return new Response("OK", { status: 200 });
    }
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
}

describe("HealthSampler with the real agent probe", () => {
  it("holds a memory-starved agent degraded through five ticks and down at the sixth", async () => {
    const { sampler, clock } = makeSampler(
      createProbes(PROBE_CONFIG, agentAnswering(MEMORY_UNAVAILABLE_AGENT)),
      CALM,
    );
    for (let tick = 1; tick <= 5; tick++) {
      await sampler.tick();
      expect(sampler.snapshot().checks.agent.status).toBe("degraded");
      expect(sampler.snapshot().status).toBe("degraded");
      clock.now += INTERVAL;
    }
    await sampler.tick();
    const snapshot = sampler.snapshot();
    expect(snapshot.checks.agent.status).toBe("down");
    expect(snapshot.status).toBe("down");
    expect((snapshot.checks.agent.message ?? "").toLowerCase()).toContain(
      "memory",
    );
  });

  it("takes an agent that cannot reach docker down at the third tick", async () => {
    const { sampler, clock } = makeSampler(
      createProbes(PROBE_CONFIG, agentAnswering(DOCKER_UNAVAILABLE_AGENT)),
      CALM,
    );
    for (let tick = 1; tick <= 2; tick++) {
      await sampler.tick();
      expect(sampler.snapshot().status).toBe("degraded");
      clock.now += INTERVAL;
    }
    await sampler.tick();
    const snapshot = sampler.snapshot();
    expect(snapshot.status).toBe("down");
    expect((snapshot.checks.agent.message ?? "").toLowerCase()).toContain(
      "docker",
    );
  });
});
