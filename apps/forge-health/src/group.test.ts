import { describe, expect, it } from "bun:test";
import { forgeHealthSnapshotCheckSchema } from "@repo/schemas/cloud";

import { type CheckDefinition, CheckGroup } from "./group";
import type { Probe } from "./probes";
import type { ProbeOutcome } from "./verdict";

const INTERVAL = 10_000;
const BUDGET = 500;
const START = Date.UTC(2026, 11, 10, 12, 0, 0);

const OK: ProbeOutcome = { kind: "ok", latencyMs: 40 };
const HARD: ProbeOutcome = {
  kind: "hard",
  latencyMs: 3,
  message: "connection refused",
};
const TIMEOUT: ProbeOutcome = { kind: "timeout", latencyMs: 3_000 };

function fixed(outcome: ProbeOutcome): Probe {
  return async () => outcome;
}

function counting(outcome: ProbeOutcome): {
  probe: Probe;
  calls: () => number;
} {
  let count = 0;
  return {
    probe: async () => {
      count += 1;
      return outcome;
    },
    calls: () => count,
  };
}

function gate(): { probe: Probe; release: (outcome: ProbeOutcome) => void } {
  let resolve: ((outcome: ProbeOutcome) => void) | null = null;
  const pending = new Promise<ProbeOutcome>((done) => {
    resolve = done;
  });
  return {
    probe: () => pending,
    release: (outcome) => resolve?.(outcome),
  };
}

const never: Probe = () => new Promise<ProbeOutcome>(() => {});

function definition(
  name: string,
  probe: Probe,
  budgetMs = BUDGET,
): CheckDefinition {
  return { name, budgetMs, probe };
}

function makeGroup(
  checks: () => CheckDefinition[] | Promise<CheckDefinition[]>,
  options: { underPressure?: boolean; intervalMs?: number } = {},
): { group: CheckGroup; clock: { now: number } } {
  const clock = { now: START };
  const group = new CheckGroup({
    area: "postgres",
    intervalMs: options.intervalMs ?? INTERVAL,
    checks,
    underPressure: () => options.underPressure ?? false,
    now: () => clock.now,
  });
  return { group, clock };
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe("CheckGroup verdicts", () => {
  it("records an ok check with its latency and its own sample time", async () => {
    const { group } = makeGroup(() => [
      definition("postgres", fixed({ kind: "ok", latencyMs: 12 })),
    ]);
    expect(await group.tick()).toBe(true);
    const check = group.snapshot().postgres;
    const at = new Date(START).toISOString();
    expect(check?.status).toBe("ok");
    expect(check?.latencyMs).toBe(12);
    expect(check?.consecutiveFailures).toBe(0);
    expect(check?.sampledAt).toBe(at);
    expect(check?.lastOkAt).toBe(at);
  });

  it("produces checks that validate against the snapshot check schema", async () => {
    const { group } = makeGroup(() => [
      definition("a", fixed(OK)),
      definition("b", fixed(HARD)),
    ]);
    await group.tick();
    const checks = group.snapshot();
    expect(Object.keys(checks).sort()).toEqual(["a", "b"]);
    for (const check of Object.values(checks)) {
      expect(forgeHealthSnapshotCheckSchema.safeParse(check).success).toBe(
        true,
      );
    }
  });

  it("reads a success over the check's budget as slow", async () => {
    const { group } = makeGroup(() => [
      definition("postgres", fixed({ kind: "ok", latencyMs: BUDGET + 1 })),
    ]);
    await group.tick();
    expect(group.snapshot().postgres?.status).toBe("slow");
  });

  it("reads one hard failure as degraded and keeps its message", async () => {
    const { group } = makeGroup(() => [definition("postgres", fixed(HARD))]);
    await group.tick();
    const check = group.snapshot().postgres;
    expect(check?.status).toBe("degraded");
    expect(check?.consecutiveFailures).toBe(1);
    expect(check?.message ?? "").toContain("connection refused");
  });

  it("goes down after three consecutive hard failures", async () => {
    const { group, clock } = makeGroup(() => [
      definition("postgres", fixed(HARD)),
    ]);
    for (let index = 0; index < 3; index++) {
      await group.tick();
      clock.now += INTERVAL;
    }
    const check = group.snapshot().postgres;
    expect(check?.status).toBe("down");
    expect(check?.consecutiveFailures).toBe(3);
  });

  it("holds timeouts taken under host pressure at degraded through three samples", async () => {
    const { group, clock } = makeGroup(
      () => [definition("postgres", fixed(TIMEOUT))],
      { underPressure: true },
    );
    for (let index = 0; index < 3; index++) {
      await group.tick();
      clock.now += INTERVAL;
    }
    clock.now -= INTERVAL;
    expect(group.snapshot().postgres?.status).toBe("degraded");
  });

  it("takes timeouts on an idle host down after three samples", async () => {
    const { group, clock } = makeGroup(
      () => [definition("postgres", fixed(TIMEOUT))],
      { underPressure: false },
    );
    for (let index = 0; index < 3; index++) {
      await group.tick();
      clock.now += INTERVAL;
    }
    clock.now -= INTERVAL;
    expect(group.snapshot().postgres?.status).toBe("down");
  });

  it("recovers to ok on a success after failures", async () => {
    let outcome: ProbeOutcome = HARD;
    const { group, clock } = makeGroup(() => [
      definition("postgres", async () => outcome),
    ]);
    await group.tick();
    clock.now += INTERVAL;
    await group.tick();
    clock.now += INTERVAL;
    outcome = OK;
    await group.tick();
    const check = group.snapshot().postgres;
    expect(check?.status).toBe("ok");
    expect(check?.consecutiveFailures).toBe(0);
  });

  it("resolves the check list on every tick", async () => {
    let names = ["a"];
    const { group, clock } = makeGroup(() =>
      names.map((name) => definition(name, fixed(OK))),
    );
    await group.tick();
    expect(Object.keys(group.snapshot())).toEqual(["a"]);
    names = ["a", "b"];
    clock.now += INTERVAL;
    await group.tick();
    expect(group.snapshot().b?.status).toBe("ok");
  });

  it("accepts an asynchronous check list", async () => {
    const { group } = makeGroup(async () => [definition("site", fixed(OK))]);
    await group.tick();
    expect(group.snapshot().site?.status).toBe("ok");
  });
});

describe("CheckGroup overruns", () => {
  it("skips a tick that arrives while the previous one is still running", async () => {
    const pending = gate();
    const { group } = makeGroup(() => [definition("postgres", pending.probe)]);
    const first = group.tick();
    expect(await group.tick()).toBe(false);
    expect(group.overruns).toBe(1);
    pending.release(OK);
    expect(await first).toBe(true);
  });

  it("counts every skipped tick", async () => {
    const pending = gate();
    const { group } = makeGroup(() => [definition("postgres", pending.probe)]);
    const first = group.tick();
    await group.tick();
    await group.tick();
    await group.tick();
    expect(group.overruns).toBe(3);
    pending.release(OK);
    await first;
  });

  it("starts at zero overruns and ticks again once the previous tick finished", async () => {
    const { group } = makeGroup(() => [definition("postgres", fixed(OK))]);
    expect(group.overruns).toBe(0);
    expect(await group.tick()).toBe(true);
    expect(await group.tick()).toBe(true);
    expect(group.overruns).toBe(0);
  });
});

describe("CheckGroup staleness", () => {
  it("keeps a check sampled exactly three intervals ago at its verdict", async () => {
    const { group, clock } = makeGroup(() => [
      definition("postgres", fixed(OK)),
    ]);
    await group.tick();
    clock.now += 3 * INTERVAL;
    expect(group.snapshot().postgres?.status).toBe("ok");
  });

  it("reads a check not re-sampled within three intervals as degraded", async () => {
    const { group, clock } = makeGroup(() => [
      definition("postgres", fixed(OK)),
    ]);
    await group.tick();
    clock.now += 3 * INTERVAL + 1;
    const check = group.snapshot().postgres;
    expect(check?.status).toBe("degraded");
    expect(check?.sampledAt).toBe(new Date(START).toISOString());
  });

  it("degrades a check whose latest tick hung past three intervals", async () => {
    let probe: Probe = fixed(OK);
    const { group, clock } = makeGroup(() => [
      definition("postgres", () => probe()),
    ]);
    await group.tick();
    probe = never;
    clock.now += INTERVAL;
    void group.tick();
    clock.now += 3 * INTERVAL;
    expect(group.snapshot().postgres?.status).toBe("degraded");
  });
});

describe("CheckGroup independence", () => {
  it("lets one group complete a tick while another group's check hangs", async () => {
    const { group: hung } = makeGroup(() => [definition("stuck", never)]);
    const { group: healthy } = makeGroup(() => [
      definition("postgres", fixed(OK)),
    ]);
    void hung.tick();
    const result = await Promise.race([
      healthy.tick(),
      sleep(500).then(() => "blocked" as const),
    ]);
    expect(result).toBe(true);
    expect(healthy.snapshot().postgres?.status).toBe("ok");
  });

  it("keeps a group's timer ticking while another group's check hangs", async () => {
    const stuck = new CheckGroup({
      area: "s3",
      intervalMs: 20,
      checks: () => [definition("canary", never)],
      underPressure: () => false,
    });
    const healthyProbe = counting(OK);
    const healthy = new CheckGroup({
      area: "postgres",
      intervalMs: 20,
      checks: () => [definition("postgres", healthyProbe.probe)],
      underPressure: () => false,
    });
    stuck.start();
    healthy.start();
    try {
      await sleep(300);
      expect(healthyProbe.calls()).toBeGreaterThanOrEqual(3);
      expect(stuck.overruns).toBeGreaterThanOrEqual(1);
      expect(healthy.overruns).toBe(0);
    } finally {
      stuck.stop();
      healthy.stop();
    }
  });

  it("stops ticking after stop", async () => {
    const probe = counting(OK);
    const group = new CheckGroup({
      area: "postgres",
      intervalMs: 20,
      checks: () => [definition("postgres", probe.probe)],
      underPressure: () => false,
    });
    group.start();
    await sleep(100);
    group.stop();
    await sleep(30);
    const after = probe.calls();
    await sleep(120);
    expect(probe.calls()).toBe(after);
  });
});
