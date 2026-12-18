import { describe, expect, it } from "bun:test";

import {
  observabilityLogsQuerySchema,
  observabilityMatcherSchema,
  observabilityRangeQuerySchema,
  observabilitySeriesQuerySchema,
  observabilitySilenceInputSchema,
  parseObservabilityStep,
  parseObservabilityTime,
} from "./observability";

const DAY_MS = 86_400_000;

describe("parseObservabilityTime", () => {
  it("reads whole unix seconds as epoch milliseconds", () => {
    expect(parseObservabilityTime("1700000000")).toBe(1_700_000_000_000);
  });

  it("reads fractional unix seconds as epoch milliseconds", () => {
    expect(parseObservabilityTime("1700000000.5")).toBe(1_700_000_000_500);
  });

  it("reads the epoch itself as zero rather than a failure", () => {
    expect(parseObservabilityTime("0")).toBe(0);
  });

  it("reads an ISO 8601 UTC timestamp", () => {
    expect(parseObservabilityTime("2023-11-14T22:13:20Z")).toBe(
      1_700_000_000_000,
    );
  });

  it("reads an ISO 8601 timestamp with milliseconds", () => {
    expect(parseObservabilityTime("2023-11-14T22:13:20.250Z")).toBe(
      1_700_000_000_250,
    );
  });

  it("honours an ISO 8601 offset", () => {
    expect(parseObservabilityTime("2023-11-14T23:13:20+01:00")).toBe(
      1_700_000_000_000,
    );
  });

  it.each(["", "abc", "yesterday", "17000x", "2023-13-45T99:99:99Z"])(
    "fails on garbage %p",
    (value) => {
      expect(parseObservabilityTime(value)).toBeNull();
    },
  );
});

describe("parseObservabilityStep", () => {
  it("reads whole seconds", () => {
    expect(parseObservabilityStep("15")).toBe(15);
  });

  it("reads fractional seconds", () => {
    expect(parseObservabilityStep("0.5")).toBe(0.5);
  });

  it("reads a seconds duration", () => {
    expect(parseObservabilityStep("30s")).toBe(30);
  });

  it("reads a minutes duration", () => {
    expect(parseObservabilityStep("5m")).toBe(300);
  });

  it("reads an hours duration", () => {
    expect(parseObservabilityStep("1h")).toBe(3_600);
  });

  it("reads a milliseconds duration as fractional seconds", () => {
    expect(parseObservabilityStep("250ms")).toBe(0.25);
  });

  it.each(["0", "0s", "-5", "", "abc", "5x", "m5"])(
    "fails on non-positive or garbage step %p",
    (value) => {
      expect(parseObservabilityStep(value)).toBeNull();
    },
  );
});

describe("observabilityRangeQuerySchema", () => {
  const base = { query: "up", start: "0", end: "100000" };

  it("accepts a step exactly at the minimum of range/1000", () => {
    expect(
      observabilityRangeQuerySchema.safeParse({ ...base, step: "100" }).success,
    ).toBe(true);
  });

  it("rejects a step below the minimum and names the minimum", () => {
    const result = observabilityRangeQuerySchema.safeParse({
      ...base,
      step: "99",
    });
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.map((issue) => issue.message).join(" "),
    ).toContain("100");
  });

  it("rejects an end equal to start", () => {
    expect(
      observabilityRangeQuerySchema.safeParse({
        query: "up",
        start: "1700000000",
        end: "1700000000",
        step: "15",
      }).success,
    ).toBe(false);
  });

  it("rejects an end before start", () => {
    expect(
      observabilityRangeQuerySchema.safeParse({
        query: "up",
        start: "1700000060",
        end: "1700000000",
        step: "15",
      }).success,
    ).toBe(false);
  });

  it("accepts mixed unix and ISO bounds", () => {
    expect(
      observabilityRangeQuerySchema.safeParse({
        query: "up",
        start: "1700000000",
        end: "2023-11-14T23:13:20Z",
        step: "30s",
      }).success,
    ).toBe(true);
  });

  it("rejects a query longer than 8192 characters", () => {
    expect(
      observabilityRangeQuerySchema.safeParse({
        ...base,
        query: "a".repeat(8_193),
        step: "100",
      }).success,
    ).toBe(false);
  });

  it("accepts a query of exactly 8192 characters", () => {
    expect(
      observabilityRangeQuerySchema.safeParse({
        ...base,
        query: "a".repeat(8_192),
        step: "100",
      }).success,
    ).toBe(true);
  });
});

describe("observabilitySeriesQuerySchema", () => {
  it("requires at least one matcher", () => {
    expect(
      observabilitySeriesQuerySchema.safeParse({ match: [] }).success,
    ).toBe(false);
  });

  it("accepts one matcher", () => {
    expect(
      observabilitySeriesQuerySchema.safeParse({ match: ["up"] }).success,
    ).toBe(true);
  });
});

describe("observabilityLogsQuerySchema", () => {
  it("defaults limit to 500 and direction to backward", () => {
    const parsed = observabilityLogsQuerySchema.parse({ query: '{app="x"}' });
    expect(parsed.limit).toBe(500);
    expect(parsed.direction).toBe("backward");
  });

  it("accepts a limit of 2000 given as a query string", () => {
    expect(
      observabilityLogsQuerySchema.parse({ query: '{app="x"}', limit: "2000" })
        .limit,
    ).toBe(2_000);
  });

  it.each(["2001", "0"])("rejects a limit of %p", (limit) => {
    expect(
      observabilityLogsQuerySchema.safeParse({ query: '{app="x"}', limit })
        .success,
    ).toBe(false);
  });

  it("rejects an unknown direction", () => {
    expect(
      observabilityLogsQuerySchema.safeParse({
        query: '{app="x"}',
        direction: "sideways",
      }).success,
    ).toBe(false);
  });
});

describe("observabilityMatcherSchema", () => {
  it("defaults isRegex to false and isEqual to true", () => {
    expect(
      observabilityMatcherSchema.parse({ name: "job", value: "api" }),
    ).toEqual({ name: "job", value: "api", isRegex: false, isEqual: true });
  });
});

describe("observabilitySilenceInputSchema", () => {
  const startsAt = "2026-12-18T10:00:00.000Z";
  const startMs = Date.parse(startsAt);
  const matcher = { name: "alertname", value: "HighLoad" };

  function input(endMs: number, count = 1) {
    return {
      matchers: Array.from({ length: count }, () => matcher),
      startsAt,
      endsAt: new Date(endMs).toISOString(),
      comment: "maintenance",
    };
  }

  it("accepts a silence ending after it starts", () => {
    expect(
      observabilitySilenceInputSchema.safeParse(input(startMs + 3_600_000))
        .success,
    ).toBe(true);
  });

  it("rejects a silence ending when it starts", () => {
    expect(
      observabilitySilenceInputSchema.safeParse(input(startMs)).success,
    ).toBe(false);
  });

  it("accepts a silence lasting exactly 365 days", () => {
    expect(
      observabilitySilenceInputSchema.safeParse(input(startMs + 365 * DAY_MS))
        .success,
    ).toBe(true);
  });

  it("rejects a silence lasting longer than 365 days", () => {
    expect(
      observabilitySilenceInputSchema.safeParse(
        input(startMs + 365 * DAY_MS + 1_000),
      ).success,
    ).toBe(false);
  });

  it("requires at least one matcher", () => {
    expect(
      observabilitySilenceInputSchema.safeParse(input(startMs + 60_000, 0))
        .success,
    ).toBe(false);
  });

  it("accepts 20 matchers and rejects 21", () => {
    expect(
      observabilitySilenceInputSchema.safeParse(input(startMs + 60_000, 20))
        .success,
    ).toBe(true);
    expect(
      observabilitySilenceInputSchema.safeParse(input(startMs + 60_000, 21))
        .success,
    ).toBe(false);
  });

  it("measures the window from now when startsAt is omitted", () => {
    const { startsAt: _omitted, ...rest } = input(Date.now() - 60_000);
    expect(observabilitySilenceInputSchema.safeParse(rest).success).toBe(false);
  });
});
