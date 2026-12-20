import { afterEach, describe, expect, it } from "bun:test";

import { cronError, isValidCron, nextCronRuns } from "./cron";

const FROM = new Date("2026-12-20T00:00:00.000Z");

function iso(dates: readonly Date[]): string[] {
  return dates.map((date) => date.toISOString());
}

const ACCEPTED = [
  "0 3 * * *",
  "*/15 * * * *",
  "0 0 3 * * *",
  "@daily",
  "0 3 * * 7",
];

const REJECTED = ["60 * * * *", "", "a b"];

describe("cronError", () => {
  it("is null for every accepted shape", () => {
    for (const expression of ACCEPTED) {
      expect({ expression, error: cronError(expression) }).toEqual({
        expression,
        error: null,
      });
    }
  });

  it("explains an out-of-range minute", () => {
    const error = cronError("60 * * * *");
    expect(typeof error).toBe("string");
    expect((error ?? "").length).toBeGreaterThan(0);
  });

  it("explains an empty expression", () => {
    const error = cronError("");
    expect(typeof error).toBe("string");
    expect((error ?? "").length).toBeGreaterThan(0);
  });

  it("explains a wrong field count", () => {
    const error = cronError("a b");
    expect(typeof error).toBe("string");
    expect((error ?? "").length).toBeGreaterThan(0);
  });

  it("trims the input before validating", () => {
    expect(cronError("  0 3 * * *  ")).toBeNull();
    expect(cronError("\t@daily\n")).toBeNull();
  });

  it("treats whitespace alone as empty", () => {
    const error = cronError("   ");
    expect(typeof error).toBe("string");
    expect((error ?? "").length).toBeGreaterThan(0);
  });
});

describe("isValidCron", () => {
  it("accepts a five-field expression", () => {
    expect(isValidCron("0 3 * * *")).toBe(true);
    expect(isValidCron("*/15 * * * *")).toBe(true);
  });

  it("accepts a six-field expression with seconds", () => {
    expect(isValidCron("0 0 3 * * *")).toBe(true);
  });

  it("accepts an alias", () => {
    expect(isValidCron("@daily")).toBe(true);
  });

  it("accepts 7 as a weekday", () => {
    expect(isValidCron("0 3 * * 7")).toBe(true);
  });

  it("rejects an out-of-range minute", () => {
    expect(isValidCron("60 * * * *")).toBe(false);
  });

  it("rejects out-of-range hour, day of month, month and weekday", () => {
    for (const expression of [
      "0 24 * * *",
      "0 0 32 * *",
      "0 0 * 13 *",
      "0 0 * * 8",
    ]) {
      expect({ expression, valid: isValidCron(expression) }).toEqual({
        expression,
        valid: false,
      });
    }
  });

  it("rejects the empty string", () => {
    expect(isValidCron("")).toBe(false);
  });

  it("rejects a wrong field count", () => {
    expect(isValidCron("a b")).toBe(false);
    expect(isValidCron("0 3 * *")).toBe(false);
  });

  it("trims the input", () => {
    expect(isValidCron("  0 3 * * *  ")).toBe(true);
  });

  it("agrees with cronError on every expression", () => {
    for (const expression of [...ACCEPTED, ...REJECTED, "0 24 * * *", "  "]) {
      expect({ expression, valid: isValidCron(expression) }).toEqual({
        expression,
        valid: cronError(expression) === null,
      });
    }
  });
});

describe("nextCronRuns", () => {
  it("lists the next two daily 03:00 UTC fires", () => {
    expect(iso(nextCronRuns("0 3 * * *", FROM, 2))).toEqual([
      "2026-12-20T03:00:00.000Z",
      "2026-12-21T03:00:00.000Z",
    ]);
  });

  it("lists the next two quarter-hour fires", () => {
    expect(iso(nextCronRuns("*/15 * * * *", FROM, 2))).toEqual([
      "2026-12-20T00:15:00.000Z",
      "2026-12-20T00:30:00.000Z",
    ]);
  });

  it("excludes a fire that falls exactly on from", () => {
    expect(iso(nextCronRuns("@daily", FROM, 2))).toEqual([
      "2026-12-21T00:00:00.000Z",
      "2026-12-22T00:00:00.000Z",
    ]);
  });

  it("reads a six-field expression with the seconds field first", () => {
    expect(iso(nextCronRuns("0 0 3 * * *", FROM, 2))).toEqual([
      "2026-12-20T03:00:00.000Z",
      "2026-12-21T03:00:00.000Z",
    ]);
  });

  it("treats weekday 7 as Sunday", () => {
    // 2026-12-20 is a Sunday.
    expect(iso(nextCronRuns("0 3 * * 7", FROM, 2))).toEqual([
      "2026-12-20T03:00:00.000Z",
      "2026-12-27T03:00:00.000Z",
    ]);
    expect(iso(nextCronRuns("0 3 * * 7", FROM, 2))).toEqual(
      iso(nextCronRuns("0 3 * * 0", FROM, 2)),
    );
  });

  it("trims the input", () => {
    expect(iso(nextCronRuns("  0 3 * * *  ", FROM, 2))).toEqual([
      "2026-12-20T03:00:00.000Z",
      "2026-12-21T03:00:00.000Z",
    ]);
  });

  it("returns as many runs as asked for", () => {
    expect(iso(nextCronRuns("0 3 * * *", FROM, 3))).toEqual([
      "2026-12-20T03:00:00.000Z",
      "2026-12-21T03:00:00.000Z",
      "2026-12-22T03:00:00.000Z",
    ]);
    expect(iso(nextCronRuns("0 3 * * *", FROM, 1))).toEqual([
      "2026-12-20T03:00:00.000Z",
    ]);
  });

  it("returns strictly increasing instants after from", () => {
    const runs = nextCronRuns("*/15 * * * *", FROM, 10);
    expect(runs).toHaveLength(10);
    let previous = FROM.getTime();
    for (const run of runs) {
      expect(run.getTime()).toBeGreaterThan(previous);
      previous = run.getTime();
    }
  });

  it("is empty for an invalid expression", () => {
    expect(nextCronRuns("60 * * * *", FROM, 2)).toEqual([]);
    expect(nextCronRuns("", FROM, 2)).toEqual([]);
    expect(nextCronRuns("a b", FROM, 2)).toEqual([]);
  });

  it("is empty for a valid expression that never fires", () => {
    expect(isValidCron("0 3 31 2 *")).toBe(true);
    expect(nextCronRuns("0 3 31 2 *", FROM, 2)).toEqual([]);
  });

  describe("on a host outside UTC", () => {
    const original = process.env.TZ;

    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });

    it("still schedules in UTC", () => {
      process.env.TZ = "America/New_York";
      expect(iso(nextCronRuns("0 3 * * *", FROM, 2))).toEqual([
        "2026-12-20T03:00:00.000Z",
        "2026-12-21T03:00:00.000Z",
      ]);
    });

    it("still schedules in UTC east of Greenwich", () => {
      process.env.TZ = "Asia/Tokyo";
      expect(iso(nextCronRuns("@daily", FROM, 2))).toEqual([
        "2026-12-21T00:00:00.000Z",
        "2026-12-22T00:00:00.000Z",
      ]);
    });
  });
});
