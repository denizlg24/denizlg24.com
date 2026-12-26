import { describe, expect, test } from "bun:test";
import { boardRow } from "./board";
import type { OptionDay } from "./day";
import type { IvBoardRow } from "./types";

/** Consecutive calendar dates ending 2026-12-23. */
const dates = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(2026, 11, 23 - (count - 1 - i)))
      .toISOString()
      .slice(0, 10),
  );

const session = (
  iv30: number | null,
  over: Partial<OptionDay> = {},
): OptionDay => ({
  date: "2026-12-23",
  spot: 200,
  iv: { "30": iv30, "90": 0.33 },
  skew: { "30": 0.04, "90": 0.03 },
  callVolume: 1_000,
  putVolume: 500,
  callOpenInterest: 8_000,
  putOpenInterest: 10_000,
  callPremium: 3_000_000,
  putPremium: 1_000_000,
  gamma: 7_500_000,
  rv20: 0.22,
  rv30: 0.2,
  ...over,
});

const archive = (ivs: (number | null)[]): OptionDay[] => {
  const on = dates(ivs.length);
  return ivs.map((iv, i) => session(iv, { date: on[i] }));
};
const outside = (ivs: number[]) => {
  const on = dates(ivs.length);
  return ivs.map((iv, i) => ({ date: on[i] ?? "", iv }));
};
const steps = (count: number, from: number, step: number) =>
  Array.from({ length: count }, (_, i) => from + i * step);

const row = (...args: Parameters<typeof boardRow>): IvBoardRow => {
  const result = boardRow(...args);
  if (!result) throw new Error("expected a row, got null");
  return result;
};

describe("boardRow", () => {
  test("is null without sessions or without a latest 30-day volatility", () => {
    expect(boardRow("AAPL", [], [])).toBeNull();
    expect(boardRow("AAPL", [], outside(steps(30, 0.2, 0.001)))).toBeNull();
    expect(boardRow("AAPL", archive([0.2, 0.21, null]), [])).toBeNull();
  });

  test("describes the last session", () => {
    const days = [
      session(0.5, { date: "2026-12-22", spot: 150, rv30: 0.9, gamma: 1 }),
      session(0.3),
    ];
    const result = row("AAPL", days, []);
    expect(result.symbol).toBe("AAPL");
    expect(result.date).toBe("2026-12-23");
    expect(result.spot).toBe(200);
    expect(result.iv30).toBe(0.3);
    expect(result.rv30).toBe(0.2);
    expect(result.gamma).toBe(7_500_000);
  });

  test("sets implied against realised volatility and 90 days against 30", () => {
    const result = row("AAPL", [session(0.3)], []);
    expect(result.premiumOverRealised).toBeCloseTo(0.1, 10);
    expect(result.slope).toBeCloseTo(0.03, 10);
  });

  test("has a negative slope when the near term is bid", () => {
    const day = session(0.5, { iv: { "30": 0.5, "90": 0.4 } });
    expect(row("AAPL", [day], []).slope).toBeCloseTo(-0.1, 10);
  });

  test("leaves out comparisons whose other side is missing", () => {
    const day = session(0.3, { iv: { "30": 0.3, "90": null }, rv30: null });
    const result = row("AAPL", [day], []);
    expect(result.rv30).toBeNull();
    expect(result.premiumOverRealised).toBeNull();
    expect(result.slope).toBeNull();
  });

  test("divides puts by calls", () => {
    const result = row("AAPL", [session(0.3)], []);
    expect(result.putCallVolume).toBeCloseTo(0.5, 10);
    expect(result.putCallOpenInterest).toBeCloseTo(1.25, 10);
  });

  test("has no put/call ratio without calls", () => {
    const day = session(0.3, { callVolume: 0, callOpenInterest: 0 });
    const result = row("AAPL", [day], []);
    expect(result.putCallVolume).toBeNull();
    expect(result.putCallOpenInterest).toBeNull();
  });
});

describe("boardRow changes", () => {
  test("come from the archive when it is long enough", () => {
    // Squares, so every lag has its own difference: 0.21^2, 0.20^2, 0.16^2, 0.
    const days = archive(steps(22, 0, 0.01).map((x) => 0.2 + x * x));
    const result = row("AAPL", days, outside(steps(60, 0.1, 0.01)));
    expect(result.change1d).toBeCloseTo(0.0441 - 0.04, 10);
    expect(result.change5d).toBeCloseTo(0.0441 - 0.0256, 10);
    expect(result.change21d).toBeCloseTo(0.0441, 10);
  });

  test("come whole from the outside series when the archive is too short", () => {
    // The two sources sit 0.2 apart: a splice would show up in the change.
    const days = archive([0.5, 0.52]);
    const result = row("AAPL", days, outside(steps(30, 0.2, 0.004)));
    expect(result.change1d).toBeCloseTo(0.02, 10);
    expect(result.change5d).toBeCloseTo(0.02, 10);
    expect(result.change21d).toBeCloseTo(0.084, 10);
  });

  test("need one more observation than the days they span", () => {
    const five = row("AAPL", archive(steps(5, 0.2, 0.01)), []);
    expect(five.change1d).toBeCloseTo(0.01, 10);
    expect(five.change5d).toBeNull();
    const six = row("AAPL", archive(steps(6, 0.2, 0.01)), []);
    expect(six.change5d).toBeCloseTo(0.05, 10);
    expect(six.change21d).toBeNull();
    const twentyOne = row("AAPL", archive(steps(21, 0.2, 0.01)), []);
    expect(twentyOne.change21d).toBeNull();
  });

  test("are null when neither series reaches back", () => {
    const result = row("AAPL", [session(0.3)], outside([0.3]));
    expect(result.change1d).toBeNull();
    expect(result.change5d).toBeNull();
    expect(result.change21d).toBeNull();
  });

  test("skip sessions without a 30-day volatility", () => {
    const result = row("AAPL", archive([0.25, null, 0.3]), []);
    expect(result.change1d).toBeCloseTo(0.05, 10);
  });
});

describe("boardRow rank and percentile", () => {
  /** Twenty observations from 0.20 to 0.40, the latest as given. */
  const ending = (latest: number, lower: number) => [
    0.2,
    0.4,
    ...Array.from({ length: 17 }, (_, i) => (i < lower - 1 ? 0.21 : 0.39)),
    latest,
  ];

  test("ranks the latest between the low and the high", () => {
    // (0.35 - 0.20) / (0.40 - 0.20)
    const result = row("AAPL", archive(ending(0.35, 10)), []);
    expect(result.observations).toBe(20);
    expect(result.rank).toBeCloseTo(75, 6);
  });

  test("ranks 0 at the low and 100 at the high", () => {
    expect(row("AAPL", archive(ending(0.2, 1)), []).rank).toBeCloseTo(0, 6);
    expect(row("AAPL", archive(ending(0.4, 1)), []).rank).toBeCloseTo(100, 6);
  });

  test("counts the earlier observations strictly below the latest", () => {
    // Of 19 earlier: all lower at a new high, 6 lower here, none at the low.
    const percentile = (ivs: number[]) =>
      row("AAPL", archive(ivs), []).percentile;
    expect(percentile(steps(20, 0.2, 0.01))).toBeCloseTo(100, 6);
    expect(percentile(ending(0.35, 6))).toBeCloseTo((100 * 6) / 19, 6);
    expect(percentile(ending(0.2, 1))).toBe(0);
  });

  test("need twenty observations", () => {
    const short = row("AAPL", archive(steps(19, 0.2, 0.01)), []);
    expect(short.observations).toBe(19);
    expect(short.rank).toBeNull();
    expect(short.percentile).toBeNull();
    const enough = row("AAPL", archive(steps(20, 0.2, 0.01)), []);
    expect(enough.observations).toBe(20);
    expect(enough.rank).not.toBeNull();
    expect(enough.percentile).not.toBeNull();
  });

  test("use the outside series when it is longer, on its own scale", () => {
    // The archive reads 0.90; the outside series ends a quarter up its range.
    const series = outside([0.2, 0.4, ...steps(27, 0.3, 0), 0.25]);
    const result = row("AAPL", archive([0.8, 0.9]), series);
    expect(result.observations).toBe(30);
    expect(result.iv30).toBe(0.9);
    expect(result.rank).toBeCloseTo(25, 6);
  });

  test("use the archive when it is longer", () => {
    const result = row(
      "AAPL",
      archive([...ending(0.35, 10), 0.35]),
      outside(steps(20, 0.8, -0.01)),
    );
    expect(result.observations).toBe(21);
    expect(result.rank).toBeCloseTo(75, 6);
  });
});
