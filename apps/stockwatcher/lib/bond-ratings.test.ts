import { describe, expect, test } from "bun:test";
import { fundRating, gradeBand } from "./bond-ratings";

const summary = (shares: Record<string, number>, duration?: number) => ({
  quoteSummary: {
    result: [
      {
        topHoldings: {
          bondRatings: Object.entries(shares).map(([key, raw]) => ({
            [key]: { raw },
          })),
          bondHoldings: { duration: { raw: duration } },
        },
      },
    ],
  },
});

describe("fund credit quality", () => {
  test("LQD averages A-", () => {
    const rating = fundRating(
      "LQD",
      summary(
        { aaa: 0.0124, aa: 0.1167, a: 0.4635, bbb: 0.4075, bb: 0, other: 0 },
        4.77,
      ),
    );
    expect(rating?.average).toBe("A-");
    expect(rating?.kind === "fund" && rating.investmentGrade).toBeCloseTo(1, 6);
    expect(rating?.kind === "fund" && rating.duration).toBe(4.77);
  });

  test("HYG averages BB- and is speculative", () => {
    const rating = fundRating(
      "HYG",
      summary({
        bbb: 0.0079,
        bb: 0.5958,
        b: 0.321,
        below_b: 0.0725,
        other: 0.0028,
      }),
    );
    expect(rating?.average).toBe("BB-");
    expect(gradeBand(rating?.average ?? "")).toBe("speculative");
  });

  test("the us_government sector share never counts as a rating", () => {
    const rating = fundRating(
      "EMB",
      summary({
        a: 0.1735,
        bbb: 0.3386,
        bb: 0.2557,
        b: 0.1916,
        below_b: 0.0393,
        us_government: 0.8785,
      }),
    );
    expect(rating?.average).toBe("BB+");
  });

  test("a fund with no rated holdings has no rating", () => {
    expect(fundRating("SPY", summary({ other: 1 }))).toBeNull();
    expect(fundRating("SPY", { quoteSummary: { result: [] } })).toBeNull();
  });
});
