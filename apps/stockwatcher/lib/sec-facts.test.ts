import { describe, expect, mock, test } from "bun:test";
import type { FundamentalPoint, TagFacts } from "./sec-facts";

mock.module("server-only", () => ({}));
const { conceptSeries } = await import("./sec-facts");

type Row = TagFacts["rows"][number];

const INTEREST = "InterestIncomeExpenseNet";
const FEES = "NoninterestIncome";
const CONTRACT = "RevenueFromContractWithCustomerExcludingAssessedTax";
const CASH = "NetCashProvidedByUsedInOperatingActivities";
const LEASE_TAGS = ["OperatingLeaseLeaseIncome", "LeaseIncome"];

const year = (fy: number, value: number): Row => [
  `${fy}-01-01`,
  `${fy}-12-31`,
  value,
  fy,
  "FY",
  "10-K",
];
const secondQuarter = (fy: number, value: number): Row => [
  `${fy}-04-01`,
  `${fy}-06-30`,
  value,
  fy,
  "Q2",
  "10-Q",
];
const firstHalf = (fy: number, value: number): Row => [
  `${fy}-01-01`,
  `${fy}-06-30`,
  value,
  fy,
  "Q2",
  "10-Q",
];

const factsOf = (tags: Record<string, Row[]>): Map<string, TagFacts> =>
  new Map(
    Object.entries(tags).map(([tag, rows]) => [
      tag,
      { tag, unit: "USD", rows },
    ]),
  );

/** Every point as "start end value", so a repeated period shows up. */
const listed = (points: FundamentalPoint[]) =>
  points.map(({ start, end, value }) => `${start} ${end} ${value}`).sort();
const revenue = (tags: Record<string, Row[]>) =>
  listed(conceptSeries(factsOf(tags), "revenue"));
const full = (fy: number, value: number) => `${fy}-01-01 ${fy}-12-31 ${value}`;

describe("conceptSeries revenue of a bank", () => {
  test("adds net interest and noninterest income in every kind of period", () => {
    expect(
      revenue({
        [INTEREST]: [
          year(2025, 260),
          firstHalf(2026, 141),
          secondQuarter(2026, 71),
        ],
        [FEES]: [year(2025, 140), firstHalf(2026, 81), secondQuarter(2026, 41)],
        [CONTRACT]: [
          year(2025, 20),
          firstHalf(2026, 10),
          secondQuarter(2026, 5),
        ],
      }),
    ).toEqual([
      full(2025, 400),
      "2026-01-01 2026-06-30 222",
      "2026-04-01 2026-06-30 112",
    ]);
  });

  test("describes a summed period like any other", () => {
    expect(
      conceptSeries(
        factsOf({ [INTEREST]: [year(2025, 260)], [FEES]: [year(2025, 140)] }),
        "revenue",
      ),
    ).toEqual([
      {
        start: "2025-01-01",
        end: "2025-12-31",
        value: 400,
        fy: 2025,
        fp: "FY",
        form: "10-K",
        unit: "USD",
        period: "FY",
      },
    ]);
  });

  test("derives nothing from only one of the two", () => {
    for (const tag of [INTEREST, FEES]) {
      expect(revenue({ [tag]: [year(2025, 260)] })).toEqual([]);
      expect(
        revenue({ [tag]: [year(2025, 260)], [CONTRACT]: [year(2025, 20)] }),
      ).toEqual([full(2025, 20)]);
    }
  });

  test("sums only the periods reported under both", () => {
    expect(
      revenue({
        [INTEREST]: [year(2023, 240), year(2024, 250)],
        [FEES]: [year(2024, 130), year(2025, 140)],
      }),
    ).toEqual([full(2024, 380)]);
  });

  test("does not sum a quarter with the half ending the same day", () => {
    expect(
      revenue({
        [INTEREST]: [firstHalf(2026, 141)],
        [FEES]: [secondQuarter(2026, 41)],
      }),
    ).toEqual([]);
  });

  test("takes the larger of the sum and a tagged total period by period", () => {
    for (const total of ["Revenues", "RevenuesNetOfInterestExpense"])
      expect(
        revenue({
          [INTEREST]: [year(2023, 240), year(2024, 250), year(2025, 260)],
          [FEES]: [year(2023, 120), year(2024, 130), year(2025, 140)],
          [total]: [year(2023, 365), year(2024, 380), year(2025, 390)],
        }),
      ).toEqual([full(2023, 365), full(2024, 380), full(2025, 400)]);
  });
});

describe("conceptSeries revenue of a landlord", () => {
  test("is its lease income over a small contract revenue", () => {
    for (const tag of LEASE_TAGS)
      expect(
        revenue({
          [tag]: [year(2025, 340), secondQuarter(2026, 92)],
          [CONTRACT]: [year(2025, 12), secondQuarter(2026, 3)],
          [CASH]: [year(2025, 130)],
        }),
      ).toEqual([full(2025, 340), "2026-04-01 2026-06-30 92"]);
  });

  test("gives way to a larger tagged total in the periods that have one", () => {
    for (const tag of LEASE_TAGS)
      expect(
        revenue({
          [tag]: [year(2024, 308), year(2025, 340)],
          Revenues: [year(2025, 360)],
          [CASH]: [year(2025, 130)],
        }),
      ).toEqual([full(2024, 308), full(2025, 360)]);
  });

  test("ignores lease income below the last year's operating cash flow", () => {
    for (const tag of LEASE_TAGS) {
      const sideline = { [tag]: [year(2025, 129)], [CASH]: [year(2025, 130)] };
      expect(revenue(sideline)).toEqual([]);
      expect(revenue({ ...sideline, [CONTRACT]: [year(2025, 12)] })).toEqual([
        full(2025, 12),
      ]);
    }
  });

  test("accepts lease income equal to the last year's operating cash flow", () => {
    for (const tag of LEASE_TAGS)
      expect(
        revenue({ [tag]: [year(2025, 130)], [CASH]: [year(2025, 130)] }),
      ).toEqual([full(2025, 130)]);
  });

  test("lets the last fiscal year decide for every period", () => {
    const rent = [year(2024, 300), year(2025, 340)];
    expect(
      revenue({
        LeaseIncome: rent,
        [CASH]: [year(2024, 900), year(2025, 130)],
      }),
    ).toEqual([full(2024, 300), full(2025, 340)]);
    expect(
      revenue({
        LeaseIncome: rent,
        [CASH]: [year(2024, 130), year(2025, 900)],
      }),
    ).toEqual([]);
  });

  test("ignores lease income without a tagged operating cash flow", () => {
    for (const tag of LEASE_TAGS)
      expect(revenue({ [tag]: [year(2025, 340)] })).toEqual([]);
  });
});

describe("conceptSeries of an ordinary company", () => {
  test("takes the largest tagged total whichever tag holds it", () => {
    for (const [large, small] of [
      ["Revenues", CONTRACT],
      [CONTRACT, "Revenues"],
    ] as const)
      expect(
        revenue({ [large]: [year(2025, 550)], [small]: [year(2025, 12)] }),
      ).toEqual([full(2025, 550)]);
  });

  test("is not moved by smaller interest, fee and lease income", () => {
    expect(
      revenue({
        Revenues: [year(2025, 550)],
        [INTEREST]: [year(2025, 8)],
        [FEES]: [year(2025, 12)],
        LeaseIncome: [year(2025, 16)],
        [CASH]: [year(2025, 130)],
      }),
    ).toEqual([full(2025, 550)]);
  });

  test("has no revenue when nothing is tagged", () => {
    expect(revenue({})).toEqual([]);
  });
});

describe("conceptSeries of other concepts", () => {
  test("takes net income from its first tag, not the largest", () => {
    expect(
      listed(
        conceptSeries(
          factsOf({
            ProfitLoss: [year(2024, 95), year(2025, 120)],
            NetIncomeLoss: [year(2025, 100)],
          }),
          "netincome",
        ),
      ),
    ).toEqual([full(2024, 95), full(2025, 100)]);
  });

  test("leaves net income alone beside a bank's and a landlord's tags", () => {
    expect(
      listed(
        conceptSeries(
          factsOf({
            NetIncomeLoss: [year(2025, 100)],
            [INTEREST]: [year(2025, 260)],
            [FEES]: [year(2025, 140)],
            LeaseIncome: [year(2025, 340)],
            [CASH]: [year(2025, 130)],
          }),
          "netincome",
        ),
      ),
    ).toEqual([full(2025, 100)]);
  });
});
