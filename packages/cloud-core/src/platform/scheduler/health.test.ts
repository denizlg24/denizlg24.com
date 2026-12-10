import { describe, expect, test } from "bun:test";
import type { PicronRun } from "@repo/schemas/platform";

import {
  advanceJobHealth,
  isRunSettled,
  type JobHealthEvent,
  type JobHealthState,
  type JobNotifyPolicy,
  type JobSettleSpec,
} from "../index";
import { run, wireRun } from "./test-fixtures.test-support";

const AFTER_3: JobNotifyPolicy = {
  afterConsecutiveFailures: 3,
  onRecovery: false,
};
const AFTER_3_RECOVER: JobNotifyPolicy = {
  afterConsecutiveFailures: 3,
  onRecovery: true,
};

interface Feed {
  state: JobHealthState | null;
  events: JobHealthEvent[];
  steps: JobHealthEvent[][];
}

/** Feeds runs one at a time, oldest first, as successive polls would see them. */
function feed(
  runs: readonly PicronRun[],
  policy: JobNotifyPolicy,
  start: JobHealthState | null = null,
): Feed {
  let state = start;
  const events: JobHealthEvent[] = [];
  const steps: JobHealthEvent[][] = [];
  for (const next of runs) {
    const step = advanceJobHealth(state, [next], policy);
    state = step.state;
    events.push(...step.events);
    steps.push(step.events);
  }
  return { state, events, steps };
}

function failures(count: number, outcome = "failed"): PicronRun[] {
  return Array.from({ length: count }, () => run(outcome));
}

describe("advanceJobHealth: counting", () => {
  test("a first failure counts one and emits nothing", () => {
    const step = advanceJobHealth(null, [run("failed")], AFTER_3);
    expect(step.state.consecutiveFailures).toBe(1);
    expect(step.events).toEqual([]);
  });

  test("consecutive failures accumulate across polls", () => {
    const { state } = feed(failures(2), AFTER_3);
    expect(state?.consecutiveFailures).toBe(2);
  });

  test("resolve_failed counts as a failure", () => {
    const { state } = feed([run("failed"), run("resolve_failed")], AFTER_3);
    expect(state?.consecutiveFailures).toBe(2);
  });

  test("a success resets the count", () => {
    const { state } = feed(
      [run("failed"), run("failed"), run("success")],
      AFTER_3,
    );
    expect(state?.consecutiveFailures).toBe(0);
  });

  test("a skipped run neither counts nor resets", () => {
    const { state } = feed(
      [run("failed"), run("skipped"), run("failed")],
      AFTER_3,
    );
    expect(state?.consecutiveFailures).toBe(2);
  });

  test("the same run passed again is not counted twice", () => {
    const only = run("failed");
    const first = advanceJobHealth(null, [only], AFTER_3);
    const second = advanceJobHealth(first.state, [only], AFTER_3);
    expect(second.state.consecutiveFailures).toBe(1);
    expect(second.events).toEqual([]);
  });

  test("the state remembers the last run it processed", () => {
    const last = run("failed");
    const { state } = feed([run("success"), last], AFTER_3);
    expect(state?.lastRunId).toBe(last.run_id);
  });

  test("no runs leaves an empty state with nothing to emit", () => {
    const step = advanceJobHealth(null, [], AFTER_3);
    expect(step.state.consecutiveFailures).toBe(0);
    expect(step.state.alerting).toBe(false);
    expect(step.events).toEqual([]);
  });

  test("a history window newest first counts the trailing failure streak", () => {
    // Picron's history is newest first: two failures after a success.
    const history = [run("failed"), run("failed"), run("success")].reverse();
    const ordered = [history[2], history[1], history[0]];
    const step = advanceJobHealth(
      null,
      ordered.filter((value): value is PicronRun => value !== undefined),
      AFTER_3,
    );
    expect(step.state.consecutiveFailures).toBe(2);
    expect(step.events).toEqual([]);
  });

  test("a history window newest first ending in a success has no streak", () => {
    const oldest = run("failed");
    const middle = run("failed");
    const newest = run("success");
    const step = advanceJobHealth(null, [newest, middle, oldest], AFTER_3);
    expect(step.state.consecutiveFailures).toBe(0);
  });
});

describe("advanceJobHealth: the failure notice", () => {
  test("emits exactly one job_failed when the count reaches the threshold", () => {
    const runs = failures(3);
    const { events, steps } = feed(runs, AFTER_3);
    expect(steps[0]).toEqual([]);
    expect(steps[1]).toEqual([]);
    expect(events.length).toBe(1);
    const [event] = events;
    expect(event?.kind).toBe("failed");
    if (event?.kind === "failed") {
      expect(event.consecutiveFailures).toBe(3);
      expect(event.run.run_id).toBe(runs[2]?.run_id ?? "missing");
    }
  });

  test("stays quiet while failures continue past the threshold", () => {
    const { events, state } = feed(failures(7), AFTER_3);
    expect(events.length).toBe(1);
    expect(state?.consecutiveFailures).toBe(7);
    expect(state?.alerting).toBe(true);
  });

  test("a threshold of 1 notifies on the first failure", () => {
    const step = advanceJobHealth(null, [run("failed")], {
      afterConsecutiveFailures: 1,
      onRecovery: false,
    });
    expect(step.events.map((event) => event.kind)).toEqual(["failed"]);
  });

  test("a batch of failures that crosses the threshold notifies once", () => {
    const step = advanceJobHealth(null, failures(5).reverse(), AFTER_3);
    expect(step.events.filter((event) => event.kind === "failed").length).toBe(
      1,
    );
    expect(step.state.consecutiveFailures).toBe(5);
  });

  test("a streak broken before the threshold does not notify", () => {
    const { events } = feed(
      [
        run("failed"),
        run("failed"),
        run("success"),
        run("failed"),
        run("failed"),
      ],
      AFTER_3,
    );
    expect(events).toEqual([]);
  });

  test("skipped runs inside a streak do not delay the notice", () => {
    const { events } = feed(
      [
        run("failed"),
        run("skipped"),
        run("failed"),
        run("skipped"),
        run("failed"),
      ],
      AFTER_3,
    );
    expect(events.map((event) => event.kind)).toEqual(["failed"]);
  });

  test("the notice carries a resolve_failed last outcome", () => {
    const { events } = feed(
      [run("failed"), run("failed"), run("resolve_failed")],
      AFTER_3,
    );
    expect(events.length).toBe(1);
    expect(events[0]?.run.outcome).toBe("resolve_failed");
  });

  test("the notice carries a failed last outcome", () => {
    const { events } = feed(
      [run("resolve_failed"), run("resolve_failed"), run("failed")],
      AFTER_3,
    );
    expect(events[0]?.run.outcome).toBe("failed");
  });
});

describe("advanceJobHealth: recovery", () => {
  test("a success after a notified streak emits job_recovered when onRecovery is on", () => {
    const success = run("success");
    const { events, state } = feed([...failures(3), success], AFTER_3_RECOVER);
    expect(events.map((event) => event.kind)).toEqual(["failed", "recovered"]);
    expect(events[1]?.run.run_id).toBe(success.run_id);
    expect(state?.alerting).toBe(false);
    expect(state?.consecutiveFailures).toBe(0);
  });

  test("a success after a notified streak emits nothing when onRecovery is off", () => {
    const { events, state } = feed([...failures(3), run("success")], AFTER_3);
    expect(events.map((event) => event.kind)).toEqual(["failed"]);
    expect(state?.alerting).toBe(false);
  });

  test("a success after an un-notified streak never emits job_recovered", () => {
    const { events } = feed([...failures(2), run("success")], AFTER_3_RECOVER);
    expect(events).toEqual([]);
  });

  test("a success with no failures before it emits nothing", () => {
    const { events } = feed([run("success"), run("success")], AFTER_3_RECOVER);
    expect(events).toEqual([]);
  });

  test("recovery is emitted once, not on every later success", () => {
    const { events } = feed(
      [...failures(3), run("success"), run("success"), run("success")],
      AFTER_3_RECOVER,
    );
    expect(events.map((event) => event.kind)).toEqual(["failed", "recovered"]);
  });

  test("a skipped run does not count as recovery", () => {
    const { events, state } = feed(
      [...failures(3), run("skipped")],
      AFTER_3_RECOVER,
    );
    expect(events.map((event) => event.kind)).toEqual(["failed"]);
    expect(state?.alerting).toBe(true);
  });

  test("a new streak after recovery notifies again", () => {
    const { events } = feed(
      [...failures(3), run("success"), ...failures(3)],
      AFTER_3_RECOVER,
    );
    expect(events.map((event) => event.kind)).toEqual([
      "failed",
      "recovered",
      "failed",
    ]);
  });

  test("an alerting state carried in from a previous poll still recovers", () => {
    const carried: JobHealthState = {
      lastRunId: "run-from-earlier",
      lastRun: null,
      consecutiveFailures: 4,
      alerting: true,
    };
    const step = advanceJobHealth(carried, [run("success")], AFTER_3_RECOVER);
    expect(step.events.map((event) => event.kind)).toEqual(["recovered"]);
  });
});

function failedAttempts(
  count: number,
  startedAt: Date,
  status = "failed",
): PicronRun {
  const base = wireRun(status);
  const attempts = Array.from({ length: count }, (_, index) => ({
    ...base,
    attempt: index + 1,
    started_at: new Date(startedAt.getTime() + index * 1_000).toISOString(),
  }));
  return run(status, {
    id: base.id,
    started_at: startedAt.toISOString(),
    attempt: count,
    attempts,
  });
}

const SETTLE_NOW = new Date("2026-12-10T12:00:00.000Z");
const TEN_SECONDS_AGO = new Date(SETTLE_NOW.getTime() - 10_000);
const ONE_DAY_AGO = new Date(SETTLE_NOW.getTime() - 86_400_000);
const ONE_RETRY: JobSettleSpec = {
  timeoutMs: 30_000,
  retry: { attempts: 1, backoffMs: 30_000 },
};
const NO_RETRY: JobSettleSpec = {
  timeoutMs: 30_000,
  retry: { attempts: 0, backoffMs: 30_000 },
};

describe("isRunSettled", () => {
  test("a recent failed first attempt with a retry left is not settled", () => {
    expect(
      isRunSettled(failedAttempts(1, TEN_SECONDS_AGO), ONE_RETRY, SETTLE_NOW),
    ).toBe(false);
  });

  test("a failed run that used every attempt is settled", () => {
    expect(
      isRunSettled(failedAttempts(2, TEN_SECONDS_AGO), ONE_RETRY, SETTLE_NOW),
    ).toBe(true);
  });

  test("a recent failure with no retries configured is settled", () => {
    expect(
      isRunSettled(failedAttempts(1, TEN_SECONDS_AGO), NO_RETRY, SETTLE_NOW),
    ).toBe(true);
  });

  test("a failed first attempt from long ago is settled", () => {
    expect(
      isRunSettled(failedAttempts(1, ONE_DAY_AGO), ONE_RETRY, SETTLE_NOW),
    ).toBe(true);
  });

  test("a success is settled", () => {
    const success = run("success", {
      started_at: TEN_SECONDS_AGO.toISOString(),
    });
    expect(isRunSettled(success, ONE_RETRY, SETTLE_NOW)).toBe(true);
  });

  test("a skipped run is settled", () => {
    const skipped = run("skipped", {
      started_at: TEN_SECONDS_AGO.toISOString(),
    });
    expect(isRunSettled(skipped, ONE_RETRY, SETTLE_NOW)).toBe(true);
  });
});

describe("isRunSettled: the settle deadline", () => {
  // Deadline = start + (attempts+1)*timeout + sum over retries of min(backoff*2^i, 600000) + 60 s.
  function deadlineMs(spec: JobSettleSpec): number {
    let backoff = 0;
    for (let index = 0; index < spec.retry.attempts; index += 1) {
      backoff += Math.min(spec.retry.backoffMs * 2 ** index, 600_000);
    }
    return (spec.retry.attempts + 1) * spec.timeoutMs + backoff + 60_000;
  }

  const TWO_RETRIES: JobSettleSpec = {
    timeoutMs: 30_000,
    retry: { attempts: 2, backoffMs: 30_000 },
  };
  const LONG_BACKOFF: JobSettleSpec = {
    timeoutMs: 10_000,
    retry: { attempts: 3, backoffMs: 400_000 },
  };

  test("the deadline for two retries of 30 s with 30 s backoff is 240 s", () => {
    // 3*30 + (30 + 60) + 60 = 240 s.
    expect(deadlineMs(TWO_RETRIES)).toBe(240_000);
  });

  for (const [label, spec] of [
    ["two retries", TWO_RETRIES],
    ["a backoff capped at 600 s", LONG_BACKOFF],
  ] as const) {
    test(`${label}: a first failed attempt just inside the deadline is not settled`, () => {
      const started = new Date(SETTLE_NOW.getTime() - deadlineMs(spec) + 1_000);
      expect(isRunSettled(failedAttempts(1, started), spec, SETTLE_NOW)).toBe(
        false,
      );
    });

    test(`${label}: a first failed attempt just past the deadline is settled`, () => {
      const started = new Date(SETTLE_NOW.getTime() - deadlineMs(spec) - 1_000);
      expect(isRunSettled(failedAttempts(1, started), spec, SETTLE_NOW)).toBe(
        true,
      );
    });
  }

  test("a failure with some retries used but not all is not settled", () => {
    expect(
      isRunSettled(failedAttempts(2, TEN_SECONDS_AGO), TWO_RETRIES, SETTLE_NOW),
    ).toBe(false);
  });

  test("a failure that used all three attempts is settled", () => {
    expect(
      isRunSettled(failedAttempts(3, TEN_SECONDS_AGO), TWO_RETRIES, SETTLE_NOW),
    ).toBe(true);
  });

  function resolveFailure(httpStatus: number | null, error: string): PicronRun {
    const base = wireRun("resolve_failed");
    const attempt = {
      ...base,
      started_at: TEN_SECONDS_AGO.toISOString(),
      http_status: httpStatus,
      error,
      attempt: 1,
    };
    return run("resolve_failed", { ...attempt, attempts: [attempt] });
  }

  test("a resolve_failed run with a 4xx http_status is settled at once", () => {
    const refused = resolveFailure(404, "resolve request refused");
    expect(isRunSettled(refused, TWO_RETRIES, SETTLE_NOW)).toBe(true);
  });

  test("a resolve_failed run whose last attempt says resolver returned 4xx is settled at once", () => {
    const refused = resolveFailure(
      null,
      "resolver returned 409: job is disabled",
    );
    expect(isRunSettled(refused, TWO_RETRIES, SETTLE_NOW)).toBe(true);
  });

  test("only the last attempt's error decides: an earlier 4xx then a 5xx is not settled", () => {
    const base = wireRun("resolve_failed");
    const first = {
      ...base,
      started_at: TEN_SECONDS_AGO.toISOString(),
      http_status: null,
      error: "resolver returned 404: not found",
      attempt: 1,
    };
    const second = {
      ...first,
      started_at: new Date(TEN_SECONDS_AGO.getTime() + 1_000).toISOString(),
      error: "resolver returned 503: unavailable",
      attempt: 2,
    };
    const flaky = run("resolve_failed", {
      ...second,
      attempts: [first, second],
    });
    expect(isRunSettled(flaky, TWO_RETRIES, SETTLE_NOW)).toBe(false);
  });

  test("a resolver 5xx with retries left is not settled", () => {
    const flaky = resolveFailure(null, "resolver returned 503: unavailable");
    expect(isRunSettled(flaky, TWO_RETRIES, SETTLE_NOW)).toBe(false);
  });

  test("a resolver network error with retries left is not settled", () => {
    const flaky = resolveFailure(
      null,
      "dial tcp 127.0.0.1:3000: connection refused",
    );
    expect(isRunSettled(flaky, TWO_RETRIES, SETTLE_NOW)).toBe(false);
  });
});

describe("advanceJobHealth with settling", () => {
  test("the spec's example: one retry, notify after 1, attempt 1 failed 10 s ago gives no job_failed", () => {
    const step = advanceJobHealth(
      null,
      [failedAttempts(1, TEN_SECONDS_AGO)],
      { afterConsecutiveFailures: 1, onRecovery: false },
      { job: ONE_RETRY, now: SETTLE_NOW },
    );
    expect(step.events.filter((event) => event.kind === "failed")).toEqual([]);
  });

  const NOTIFY_FIRST: JobNotifyPolicy = {
    afterConsecutiveFailures: 1,
    onRecovery: false,
  };

  test("an unsettled failure does not notify", () => {
    const step = advanceJobHealth(
      null,
      [failedAttempts(1, TEN_SECONDS_AGO)],
      NOTIFY_FIRST,
      { job: ONE_RETRY, now: SETTLE_NOW },
    );
    expect(step.events).toEqual([]);
    expect(step.state.consecutiveFailures).toBe(0);
  });

  test("an unsettled failure is judged once it settles", () => {
    const first = failedAttempts(1, TEN_SECONDS_AGO);
    const pending = advanceJobHealth(null, [first], NOTIFY_FIRST, {
      job: ONE_RETRY,
      now: SETTLE_NOW,
    });
    const settled = failedAttempts(2, TEN_SECONDS_AGO);
    const sameRun: PicronRun = { ...settled, run_id: first.run_id };
    const later = advanceJobHealth(pending.state, [sameRun], NOTIFY_FIRST, {
      job: ONE_RETRY,
      now: new Date(SETTLE_NOW.getTime() + 40_000),
    });
    expect(later.events.map((event) => event.kind)).toEqual(["failed"]);
    expect(later.state.consecutiveFailures).toBe(1);
  });

  test("the walk stops at an unsettled run: a newer settled failure waits behind it", () => {
    const earlier = run("success", { started_at: ONE_DAY_AGO.toISOString() });
    const prior: JobHealthState = {
      lastRunId: earlier.run_id,
      lastRun: null,
      consecutiveFailures: 0,
      alerting: false,
    };
    const unsettled = failedAttempts(1, TEN_SECONDS_AGO);
    const newerSettled = failedAttempts(
      2,
      new Date(SETTLE_NOW.getTime() - 5_000),
    );
    // Picron's history is newest first.
    const step = advanceJobHealth(
      prior,
      [newerSettled, unsettled, earlier],
      NOTIFY_FIRST,
      { job: ONE_RETRY, now: SETTLE_NOW },
    );
    expect(step.events).toEqual([]);
    expect(step.state.consecutiveFailures).toBe(0);
    expect(step.state.lastRunId).toBe(earlier.run_id);
  });

  test("a settled failure with retries exhausted notifies", () => {
    const step = advanceJobHealth(
      null,
      [failedAttempts(2, TEN_SECONDS_AGO)],
      NOTIFY_FIRST,
      { job: ONE_RETRY, now: SETTLE_NOW },
    );
    expect(step.events.map((event) => event.kind)).toEqual(["failed"]);
  });
});
