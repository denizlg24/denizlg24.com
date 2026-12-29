import { describe, expect, test } from "bun:test";
import {
  anyFund,
  type FundFilter,
  type FundMetric,
  fundCriteria,
  fundFields,
  fundFilterSchema,
  invertedFundRange,
} from "./fund-filter";

const open = { min: null, max: null };

/** Every criterion of the spec, none of them in force. */
const nothing: FundFilter = {
  kinds: [],
  exchanges: [],
  categories: [],
  families: [],
  income: [],
  options: [],
  dividendYield: open,
  averageVolume: open,
  turnover: open,
  price: open,
  volume: open,
  relativeVolume: open,
  age: open,
  change: open,
  week: open,
  month: open,
  quarter: open,
  half: open,
  ytd: open,
  year: open,
  fromHigh: open,
  fromLow: open,
  fromAverage50: open,
  fromAverage200: open,
  assets: open,
  expenseRatio: open,
  dividendGrowth: open,
  dividendGrowth3Y: open,
  return3Y: open,
  return5Y: open,
  flow3M: open,
  flow1Y: open,
};

const ranges: FundMetric[] = [
  "dividendYield",
  "averageVolume",
  "turnover",
  "price",
  "volume",
  "relativeVolume",
  "age",
  "change",
  "week",
  "month",
  "quarter",
  "half",
  "ytd",
  "year",
  "fromHigh",
  "fromLow",
  "fromAverage50",
  "fromAverage200",
  "assets",
  "expenseRatio",
  "dividendGrowth",
  "dividendGrowth3Y",
  "return3Y",
  "return5Y",
  "flow3M",
  "flow1Y",
];

const filterOf = (criteria: Partial<FundFilter>): FundFilter => ({
  ...nothing,
  ...criteria,
});

describe("fund filter defaults", () => {
  test("an empty filter has empty lists and open bounds", () => {
    expect(fundFilterSchema.parse({})).toEqual(nothing);
  });

  test("any fund is the empty filter", () => {
    expect(anyFund).toEqual(nothing);
  });

  test("a half-given range leaves the other bound open", () => {
    expect(
      fundFilterSchema.parse({ expenseRatio: { max: 0.2 } }).expenseRatio,
    ).toEqual({ min: null, max: 0.2 });
  });

  test("a full filter parses to itself", () => {
    const full = filterOf({
      kinds: ["equity", "bond", "commodity", "crypto", "leveraged"],
      exchanges: ["XETRA"],
      categories: ["Large Blend"],
      families: ["Vanguard"],
      income: ["distributing", "accumulating"],
      options: ["listed", "none"],
      fromHigh: { min: -10, max: 0 },
      return5Y: { min: 50, max: null },
      flow1Y: { min: null, max: -5 },
    });
    expect(fundFilterSchema.parse(full)).toEqual(full);
  });

  test("an unknown kind is refused", () => {
    expect(fundFilterSchema.safeParse({ kinds: ["house"] }).success).toBe(
      false,
    );
  });

  test("an unknown income or options choice is refused", () => {
    expect(fundFilterSchema.safeParse({ income: ["monthly"] }).success).toBe(
      false,
    );
    expect(fundFilterSchema.safeParse({ options: ["weekly"] }).success).toBe(
      false,
    );
  });

  test("a filter saved before the newer criteria existed parses with them unset", () => {
    const {
      income: _income,
      options: _options,
      dividendGrowth: _dividendGrowth,
      dividendGrowth3Y: _dividendGrowth3Y,
      return3Y: _return3Y,
      return5Y: _return5Y,
      flow3M: _flow3M,
      flow1Y: _flow1Y,
      ...saved
    } = filterOf({ kinds: ["bond"], expenseRatio: { min: null, max: 0.2 } });
    const parsed = fundFilterSchema.parse(saved);
    expect(parsed).toEqual(
      filterOf({ kinds: ["bond"], expenseRatio: { min: null, max: 0.2 } }),
    );
    expect(fundCriteria(parsed).toSorted()).toEqual(["expenseRatio", "kinds"]);
  });
});

describe("criteria in force", () => {
  test("any fund has none", () => {
    expect(fundCriteria(anyFund)).toEqual([]);
  });

  test.each(ranges)("%s counts with either bound, 0 included", (key) => {
    for (const range of [
      { min: 1, max: null },
      { min: null, max: 1 },
      { min: 1, max: 2 },
      { min: 0, max: null },
      { min: null, max: 0 },
    ])
      expect(fundCriteria(filterOf({ [key]: range }))).toEqual([key]);
  });

  test("a list counts once it names something", () => {
    expect(fundCriteria(filterOf({ kinds: ["bond"] }))).toEqual(["kinds"]);
    expect(fundCriteria(filterOf({ exchanges: ["XETRA"] }))).toEqual([
      "exchanges",
    ]);
    expect(fundCriteria(filterOf({ categories: ["Large Blend"] }))).toEqual([
      "categories",
    ]);
    expect(fundCriteria(filterOf({ families: ["Vanguard"] }))).toEqual([
      "families",
    ]);
    expect(fundCriteria(filterOf({ income: ["distributing"] }))).toEqual([
      "income",
    ]);
    expect(fundCriteria(filterOf({ options: ["none"] }))).toEqual(["options"]);
  });

  test("several criteria are each given once", () => {
    const keys = fundCriteria(
      filterOf({
        kinds: ["bond", "equity"],
        families: ["Vanguard"],
        expenseRatio: { min: 0, max: 0.2 },
        assets: { min: 1e9, max: null },
      }),
    );
    expect(keys.toSorted()).toEqual([
      "assets",
      "expenseRatio",
      "families",
      "kinds",
    ]);
  });
});

describe("inverted ranges", () => {
  test.each(ranges)(
    "%s is found when its minimum is above its maximum",
    (key) => {
      expect(
        invertedFundRange(filterOf({ [key]: { min: 2, max: 1 } }))?.key,
      ).toBe(key);
    },
  );

  test("equal, ordered and half-open bounds are fine", () => {
    expect(invertedFundRange(anyFund)).toBeUndefined();
    expect(
      invertedFundRange(
        filterOf({
          price: { min: 10, max: 10 },
          change: { min: -5, max: -1 },
          assets: { min: 1e9, max: null },
          expenseRatio: { min: null, max: 0 },
        }),
      ),
    ).toBeUndefined();
  });

  test("bounds of 0 and below are compared too", () => {
    expect(
      invertedFundRange(filterOf({ change: { min: 0, max: -1 } }))?.key,
    ).toBe("change");
    expect(
      invertedFundRange(filterOf({ change: { min: 1, max: 0 } }))?.key,
    ).toBe("change");
  });

  test("a good range does not hide a bad one", () => {
    expect(
      invertedFundRange(
        filterOf({
          dividendYield: { min: 1, max: 5 },
          expenseRatio: { min: 0.5, max: 0.1 },
        }),
      )?.key,
    ).toBe("expenseRatio");
  });
});

describe("fund fields", () => {
  test("there is one per range", () => {
    expect(fundFields.map((field) => field.key).toSorted()).toEqual(
      ranges.toSorted(),
    );
  });

  for (const { key, presets } of fundFields) {
    test(`${key}: every preset bounds something and is not inverted`, () => {
      for (const { label, min, max } of presets) {
        expect([label, min !== null || max !== null]).toEqual([label, true]);
        if (min !== null && max !== null) expect(min).toBeLessThanOrEqual(max);
      }
    });

    test(`${key}: preset labels are unique`, () => {
      const labels = presets.map((preset) => preset.label);
      expect(labels).toEqual([...new Set(labels)]);
    });
  }
});
