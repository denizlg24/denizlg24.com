import { describe, expect, test } from "bun:test";
import { itemsDone, shareDone, timeLeft } from "./eval-progress";

const NOW = 1_800_000_000_000;

describe("items done", () => {
  test("counts failed items as done", () => {
    expect(itemsDone({ total: 10, completed: 3, failed: 2 })).toBe(5);
  });

  test("is zero before the first", () => {
    expect(itemsDone({ total: 10, completed: 0, failed: 0 })).toBe(0);
  });
});

describe("share done", () => {
  test("is the done items over all of them", () => {
    expect(shareDone({ total: 8, completed: 1, failed: 1 })).toBe(0.25);
  });

  test("is 0 for a run without items", () => {
    expect(shareDone({ total: 0, completed: 0, failed: 0 })).toBe(0);
  });

  test("is 0 at the start and 1 at the end, failures included", () => {
    expect(shareDone({ total: 4, completed: 0, failed: 0 })).toBe(0);
    expect(shareDone({ total: 4, completed: 3, failed: 1 })).toBe(1);
    expect(shareDone({ total: 4, completed: 0, failed: 4 })).toBe(1);
  });
});

describe("time left", () => {
  test("extrapolates the pace so far, failures included", () => {
    // 4 of 10 in 8 s is 2 s each; 6 remain.
    const left = timeLeft(
      { total: 10, completed: 3, failed: 1, startedAt: NOW - 8000 },
      NOW,
    );
    expect(left).toBeCloseTo(12_000, 0);
  });

  test("equals the elapsed time at the halfway mark", () => {
    const left = timeLeft(
      { total: 2, completed: 1, failed: 0, startedAt: NOW - 5000 },
      NOW,
    );
    expect(left).toBeCloseTo(5000, 0);
  });

  test("is known after a failed first item", () => {
    const left = timeLeft(
      { total: 3, completed: 0, failed: 1, startedAt: NOW - 1000 },
      NOW,
    );
    expect(left).toBeCloseTo(2000, 0);
  });

  test("is null before the first item is done", () => {
    const run = { total: 10, completed: 0, failed: 0, startedAt: NOW - 8000 };
    expect(timeLeft(run, NOW)).toBeNull();
  });

  test("is null after the last item, however it ended", () => {
    const startedAt = NOW - 8000;
    expect(
      timeLeft({ total: 4, completed: 4, failed: 0, startedAt }, NOW),
    ).toBeNull();
    expect(
      timeLeft({ total: 4, completed: 1, failed: 3, startedAt }, NOW),
    ).toBeNull();
  });

  test("is null for a run that has not started or has no items", () => {
    expect(
      timeLeft({ total: 4, completed: 1, failed: 0, startedAt: null }, NOW),
    ).toBeNull();
    expect(
      timeLeft({ total: 0, completed: 0, failed: 0, startedAt: NOW }, NOW),
    ).toBeNull();
  });
});
