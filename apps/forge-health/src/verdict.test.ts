import { describe, expect, it } from "bun:test";
import type { ForgeHealthCheck, ForgeHostPressure } from "@repo/schemas/cloud";

import {
  isUnderPressure,
  judgeCheck,
  type OverallInput,
  overallStatus,
  type ProbeSample,
} from "./verdict";

const BUDGET = 1000;

function success(latencyMs: number, underPressure = false): ProbeSample {
  return { outcome: { kind: "ok", latencyMs }, underPressure };
}

function hard(underPressure = false): ProbeSample {
  return {
    outcome: { kind: "hard", latencyMs: 12, message: "connection refused" },
    underPressure,
  };
}

function pressuredTimeout(): ProbeSample {
  return { outcome: { kind: "timeout", latencyMs: 3000 }, underPressure: true };
}

function idleTimeout(): ProbeSample {
  return {
    outcome: { kind: "timeout", latencyMs: 3000 },
    underPressure: false,
  };
}

function starved(underPressure = false): ProbeSample {
  return {
    outcome: {
      kind: "starved",
      latencyMs: 30,
      message: "allocatable memory 0 MB",
    },
    underPressure,
  };
}

function repeat(count: number, make: () => ProbeSample): ProbeSample[] {
  return Array.from({ length: count }, make);
}

describe("judgeCheck", () => {
  it("reads a success within budget as ok", () => {
    expect(judgeCheck([success(200)], BUDGET).status).toBe("ok");
  });

  it("reads a success exactly at the budget as ok", () => {
    expect(judgeCheck([success(BUDGET)], BUDGET).status).toBe("ok");
  });

  it("reads a success over budget as slow", () => {
    expect(judgeCheck([success(BUDGET + 1)], BUDGET).status).toBe("slow");
  });

  it("reads a single hard failure as degraded", () => {
    expect(judgeCheck([hard()], BUDGET).status).toBe("degraded");
  });

  it("reads a single timeout as degraded", () => {
    expect(judgeCheck([idleTimeout()], BUDGET).status).toBe("degraded");
    expect(judgeCheck([pressuredTimeout()], BUDGET).status).toBe("degraded");
  });

  it("stays degraded on two consecutive hard failures", () => {
    expect(judgeCheck(repeat(2, hard), BUDGET).status).toBe("degraded");
  });

  it("goes down on three consecutive hard failures", () => {
    const verdict = judgeCheck(repeat(3, hard), BUDGET);
    expect(verdict.status).toBe("down");
    expect(verdict.consecutiveFailures).toBe(3);
  });

  it("goes down on three consecutive hard failures even under pressure", () => {
    expect(
      judgeCheck(
        repeat(3, () => hard(true)),
        BUDGET,
      ).status,
    ).toBe("down");
  });

  it("goes down on three consecutive timeouts on an idle host", () => {
    expect(judgeCheck(repeat(3, idleTimeout), BUDGET).status).toBe("down");
  });

  it("keeps pressured timeouts degraded through the fifth", () => {
    for (let count = 1; count <= 5; count++) {
      expect(judgeCheck(repeat(count, pressuredTimeout), BUDGET).status).toBe(
        "degraded",
      );
    }
  });

  it("takes pressured timeouts down at the sixth", () => {
    const verdict = judgeCheck(repeat(6, pressuredTimeout), BUDGET);
    expect(verdict.status).toBe("down");
    expect(verdict.consecutiveFailures).toBe(6);
  });

  it("uses the short threshold when a hard failure opens a pressured run", () => {
    expect(
      judgeCheck([hard(), pressuredTimeout(), pressuredTimeout()], BUDGET)
        .status,
    ).toBe("down");
  });

  it("uses the short threshold when a hard failure ends a pressured run", () => {
    expect(
      judgeCheck([pressuredTimeout(), pressuredTimeout(), hard()], BUDGET)
        .status,
    ).toBe("down");
  });

  it("uses the short threshold when an idle-host timeout is in the run", () => {
    expect(
      judgeCheck(
        [pressuredTimeout(), idleTimeout(), pressuredTimeout()],
        BUDGET,
      ).status,
    ).toBe("down");
  });

  it("stays degraded on a mixed run of two", () => {
    expect(judgeCheck([hard(), pressuredTimeout()], BUDGET).status).toBe(
      "degraded",
    );
  });

  it("resets the run on a success", () => {
    const verdict = judgeCheck(
      [hard(), hard(), success(100), hard(), hard()],
      BUDGET,
    );
    expect(verdict.status).toBe("degraded");
    expect(verdict.consecutiveFailures).toBe(2);
  });

  it("reads ok again on a success after a down run", () => {
    const verdict = judgeCheck([...repeat(4, hard), success(100)], BUDGET);
    expect(verdict.status).toBe("ok");
    expect(verdict.consecutiveFailures).toBe(0);
  });

  it("counts only the pressured timeouts after the last success", () => {
    const history = [
      ...repeat(4, pressuredTimeout),
      success(100),
      ...repeat(5, pressuredTimeout),
    ];
    const verdict = judgeCheck(history, BUDGET);
    expect(verdict.status).toBe("degraded");
    expect(verdict.consecutiveFailures).toBe(5);
  });

  it("reads a single starved failure as degraded", () => {
    expect(judgeCheck([starved()], BUDGET).status).toBe("degraded");
  });

  it("keeps starved failures degraded through the fifth", () => {
    for (let count = 1; count <= 5; count++) {
      expect(
        judgeCheck(
          repeat(count, () => starved()),
          BUDGET,
        ).status,
      ).toBe("degraded");
    }
  });

  it("takes starved failures down at the sixth", () => {
    const verdict = judgeCheck(
      repeat(6, () => starved()),
      BUDGET,
    );
    expect(verdict.status).toBe("down");
    expect(verdict.consecutiveFailures).toBe(6);
  });

  it("holds starved failures taken under host pressure to the long threshold", () => {
    expect(
      judgeCheck(
        repeat(5, () => starved(true)),
        BUDGET,
      ).status,
    ).toBe("degraded");
    expect(
      judgeCheck(
        repeat(6, () => starved(true)),
        BUDGET,
      ).status,
    ).toBe("down");
  });

  it("treats a run of starved failures and pressured timeouts as one pressure run", () => {
    const run = [
      starved(),
      pressuredTimeout(),
      starved(),
      pressuredTimeout(),
      starved(),
    ];
    expect(judgeCheck(run, BUDGET).status).toBe("degraded");
    expect(judgeCheck([...run, pressuredTimeout()], BUDGET).status).toBe(
      "down",
    );
  });

  it("uses the short threshold when a hard failure joins a starved run", () => {
    expect(judgeCheck([starved(), starved(), hard()], BUDGET).status).toBe(
      "down",
    );
  });

  it("resets a starved run on a success", () => {
    const verdict = judgeCheck(
      [...repeat(5, () => starved()), success(100), starved()],
      BUDGET,
    );
    expect(verdict.status).toBe("degraded");
    expect(verdict.consecutiveFailures).toBe(1);
  });

  it("counts no failures on a success", () => {
    expect(judgeCheck([success(100)], BUDGET).consecutiveFailures).toBe(0);
  });
});

function pressure(partial: Partial<ForgeHostPressure>): ForgeHostPressure {
  return { cpu: null, memory: null, io: null, ...partial };
}

describe("isUnderPressure", () => {
  it("is pressured at memory some avg10 of 10", () => {
    expect(isUnderPressure(pressure({ memory: { some: 10, full: 0 } }))).toBe(
      true,
    );
  });

  it("is not pressured just below memory some 10", () => {
    expect(isUnderPressure(pressure({ memory: { some: 9.99, full: 0 } }))).toBe(
      false,
    );
  });

  it("is pressured at cpu some avg10 of 50", () => {
    expect(isUnderPressure(pressure({ cpu: { some: 50, full: null } }))).toBe(
      true,
    );
  });

  it("is not pressured just below cpu some 50", () => {
    expect(
      isUnderPressure(pressure({ cpu: { some: 49.99, full: null } })),
    ).toBe(false);
  });

  it("is pressured at io full avg10 of 10", () => {
    expect(isUnderPressure(pressure({ io: { some: 10, full: 10 } }))).toBe(
      true,
    );
  });

  it("is not pressured just below io full 10", () => {
    expect(isUnderPressure(pressure({ io: { some: 10, full: 9.99 } }))).toBe(
      false,
    );
  });

  it("reads io from full, not some", () => {
    expect(isUnderPressure(pressure({ io: { some: 95, full: 0 } }))).toBe(
      false,
    );
  });

  it("is not pressured with an io full that is not reported", () => {
    expect(isUnderPressure(pressure({ io: { some: 95, full: null } }))).toBe(
      false,
    );
  });

  it("is not pressured for null pressure", () => {
    expect(isUnderPressure(null)).toBe(false);
  });

  it("is not pressured when every resource is missing", () => {
    expect(isUnderPressure(pressure({}))).toBe(false);
  });

  it("is pressured when any one resource crosses its threshold", () => {
    expect(
      isUnderPressure({
        cpu: { some: 1, full: null },
        memory: { some: 1, full: 0 },
        io: { some: 40, full: 12 },
      }),
    ).toBe(true);
  });
});

type Status = ForgeHealthCheck["status"];

function checks(
  statuses: Partial<Record<"docker" | "agent" | "edge" | "tunnel", Status>>,
): OverallInput["checks"] {
  const out: Record<string, Pick<ForgeHealthCheck, "status"> | undefined> = {};
  for (const [name, status] of Object.entries(statuses)) {
    out[name] = { status };
  }
  return out;
}

const INTERVAL = 10_000;
const NOW = 1_800_000_000_000;

function overall(
  statuses: Partial<Record<"docker" | "agent" | "edge" | "tunnel", Status>>,
  ageMs = 0,
) {
  return overallStatus({
    checks: checks(statuses),
    sampledAtMs: NOW - ageMs,
    nowMs: NOW,
    sampleIntervalMs: INTERVAL,
  });
}

describe("overallStatus", () => {
  it("is starting before anything was sampled", () => {
    expect(
      overallStatus({
        checks: {},
        sampledAtMs: null,
        nowMs: NOW,
        sampleIntervalMs: INTERVAL,
      }),
    ).toBe("starting");
  });

  it("is ok when every check is ok and the sample is fresh", () => {
    expect(
      overall({ docker: "ok", agent: "ok", edge: "ok", tunnel: "ok" }),
    ).toBe("ok");
  });

  it("is ok with only docker and agent configured", () => {
    expect(overall({ docker: "ok", agent: "ok" })).toBe("ok");
  });

  it("is down when docker is down", () => {
    expect(overall({ docker: "down", agent: "ok" })).toBe("down");
  });

  it("is down when the agent is down", () => {
    expect(overall({ docker: "ok", agent: "down" })).toBe("down");
  });

  it("is only degraded when the edge is down", () => {
    expect(overall({ docker: "ok", agent: "ok", edge: "down" })).toBe(
      "degraded",
    );
  });

  it("is only degraded when the tunnel is down", () => {
    expect(overall({ docker: "ok", agent: "ok", tunnel: "down" })).toBe(
      "degraded",
    );
  });

  it("is degraded when a check is slow", () => {
    expect(overall({ docker: "ok", agent: "slow" })).toBe("degraded");
  });

  it("is degraded when a check is degraded", () => {
    expect(overall({ docker: "degraded", agent: "ok" })).toBe("degraded");
  });

  it("is degraded when the snapshot is older than three intervals", () => {
    expect(overall({ docker: "ok", agent: "ok" }, 3 * INTERVAL + 1)).toBe(
      "degraded",
    );
  });

  it("stays ok at exactly three intervals old", () => {
    expect(overall({ docker: "ok", agent: "ok" }, 3 * INTERVAL)).toBe("ok");
  });

  it("stays ok two intervals old", () => {
    expect(overall({ docker: "ok", agent: "ok" }, 2 * INTERVAL)).toBe("ok");
  });

  it("is only degraded when docker is down but the snapshot is stale", () => {
    expect(overall({ docker: "down", agent: "ok" }, 3 * INTERVAL + 1)).toBe(
      "degraded",
    );
  });

  it("is only degraded when the agent is down but the snapshot is stale", () => {
    expect(overall({ docker: "ok", agent: "down" }, 3 * INTERVAL + 1)).toBe(
      "degraded",
    );
  });

  it("is only degraded when both critical checks are down in a stale snapshot", () => {
    expect(overall({ docker: "down", agent: "down" }, 10 * INTERVAL)).toBe(
      "degraded",
    );
  });

  it("is still down when docker is down exactly three intervals old", () => {
    expect(overall({ docker: "down", agent: "ok" }, 3 * INTERVAL)).toBe("down");
  });

  it("is still down when the agent is down exactly three intervals old", () => {
    expect(overall({ docker: "ok", agent: "down" }, 3 * INTERVAL)).toBe("down");
  });

  it("is still down when docker is down two intervals old", () => {
    expect(overall({ docker: "down", agent: "ok" }, 2 * INTERVAL)).toBe("down");
  });

  it("measures staleness in the configured interval", () => {
    const input = (ageMs: number, sampleIntervalMs: number): OverallInput => ({
      checks: checks({ docker: "down", agent: "ok" }),
      sampledAtMs: NOW - ageMs,
      nowMs: NOW,
      sampleIntervalMs,
    });
    expect(overallStatus(input(60_000, 20_000))).toBe("down");
    expect(overallStatus(input(60_001, 20_000))).toBe("degraded");
  });

  it("is starting before anything was sampled even with a down check", () => {
    expect(
      overallStatus({
        checks: checks({ docker: "down", agent: "down" }),
        sampledAtMs: null,
        nowMs: NOW,
        sampleIntervalMs: INTERVAL,
      }),
    ).toBe("starting");
  });
});
