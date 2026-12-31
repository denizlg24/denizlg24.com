import { describe, expect, test } from "bun:test";
import {
  type GpuPrices,
  mergeGpuPrices,
  quarterlySpend,
  quoted,
  type SpendRow,
} from "./compute";

describe("GPU price history", () => {
  const day = (date: string, price: number) => ({
    date,
    price,
    low: null,
    high: null,
    clouds: 5,
  });
  const daysOf = (prices: GpuPrices, name: string) =>
    prices
      .filter((gpu) => gpu.name === name)
      .flatMap(({ points }) =>
        points.map(({ date, price }) => [date, price] as const),
      );

  const held: GpuPrices = [
    {
      name: "Alpha 80GB",
      points: [day("2026-11-01", 2), day("2026-11-02", 2.1)],
    },
    { name: "Retired 16GB", points: [day("2026-10-01", 0.3)] },
  ];

  test("new days extend the stored ones and win on a shared date", () => {
    const fresh: GpuPrices = [
      {
        name: "Alpha 80GB",
        points: [day("2026-11-02", 2.4), day("2026-11-03", 2.5)],
      },
    ];
    expect(daysOf(mergeGpuPrices(held, fresh), "Alpha 80GB")).toEqual([
      ["2026-11-01", 2],
      ["2026-11-02", 2.4],
      ["2026-11-03", 2.5],
    ]);
  });

  test("days come out sorted even when they went in newest first", () => {
    const fresh: GpuPrices = [
      {
        name: "Alpha 80GB",
        points: [
          day("2026-11-04", 4),
          day("2026-10-31", 1),
          day("2026-11-03", 3),
        ],
      },
    ];
    expect(
      daysOf(mergeGpuPrices(held, fresh), "Alpha 80GB").map(([date]) => date),
    ).toEqual([
      "2026-10-31",
      "2026-11-01",
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
    ]);
  });

  test("cards on only one side are kept", () => {
    const merged = mergeGpuPrices(held, [
      { name: "Beta 24GB", points: [day("2026-11-03", 0.7)] },
    ]);
    expect(merged.map(({ name }) => name).sort()).toEqual([
      "Alpha 80GB",
      "Beta 24GB",
      "Retired 16GB",
    ]);
    expect(daysOf(merged, "Retired 16GB")).toEqual([["2026-10-01", 0.3]]);
    expect(daysOf(merged, "Beta 24GB")).toEqual([["2026-11-03", 0.7]]);
  });

  test("an empty read loses nothing and a first read keeps everything", () => {
    expect(daysOf(mergeGpuPrices(held, []), "Alpha 80GB")).toEqual(
      daysOf(held, "Alpha 80GB"),
    );
    expect(daysOf(mergeGpuPrices([], held), "Alpha 80GB")).toEqual(
      daysOf(held, "Alpha 80GB"),
    );
    expect(mergeGpuPrices([], [])).toEqual([]);
  });

  test("merging the same read twice changes nothing", () => {
    const once = mergeGpuPrices(held, held);
    expect(mergeGpuPrices(once, held)).toEqual(once);
  });
});

describe("cards still quoted", () => {
  const card = (name: string, ...dates: string[]) => ({
    name,
    points: dates.map((date) => ({
      date,
      price: 2,
      low: 1.5,
      high: null,
      clouds: 5,
    })),
  });

  test("no cards, none quoted", () => {
    expect(quoted([])).toEqual([]);
  });

  test("a card seven days behind the newest stays and one eight days behind goes", () => {
    const eight = card("Eight 16GB", "2026-11-26", "2026-11-27");
    const seven = card("Seven 24GB", "2026-11-27", "2026-11-28");
    const newest = card("Newest 80GB", "2026-12-04", "2026-12-05");
    expect(quoted([eight, seven, newest])).toEqual([seven, newest]);
    expect(quoted([newest, seven, eight])).toEqual([newest, seven]);
  });

  test("a card is judged by its newest reading and keeps its old ones", () => {
    const longRunning = card("Alpha 80GB", "2025-01-01", "2026-12-05");
    const recent = card("Beta 24GB", "2026-12-04");
    expect(quoted([longRunning, recent])).toEqual([longRunning, recent]);
  });

  test("age is measured against the newest card, not today", () => {
    const old = [card("Alpha 80GB", "2020-03-01"), card("Beta", "2020-03-04")];
    expect(quoted(old)).toEqual(old);
  });

  test("a card that stopped being quoted is hidden but still stored", () => {
    const retired = card("Retired 16GB", "2026-10-01");
    const stored = mergeGpuPrices(
      [retired, card("Alpha 80GB", "2026-12-04")],
      [card("Alpha 80GB", "2026-12-05")],
    );
    expect(stored).toContainEqual(retired);
    expect(quoted(stored)).toEqual([
      card("Alpha 80GB", "2026-12-04", "2026-12-05"),
    ]);
  });
});

describe("quarterly spending", () => {
  const spent = (start: string, end: string, billions: number): SpendRow => ({
    start,
    end,
    val: billions * 1e9,
    filed: "2026-12-01",
  });
  const inBillions = (rows: SpendRow[]) =>
    [...quarterlySpend(rows)]
      .sort((a, b) => a.quarter.localeCompare(b.quarter))
      .map(({ value }) => Math.round(value / 1e3) / 1e6);

  test("no filings, no quarters", () => {
    expect(quarterlySpend([])).toEqual([]);
  });

  test("amounts stay in the dollars they were filed in", () => {
    expect(
      quarterlySpend([
        spent("2025-01-01", "2025-03-31", 10),
        spent("2025-01-01", "2025-06-30", 22),
      ])
        .map(({ value }) => value)
        .sort((a, b) => a - b),
    ).toEqual([10_000_000_000, 12_000_000_000]);
  });

  test("running totals become single quarters", () => {
    const rows = [
      spent("2025-01-01", "2025-03-31", 10),
      spent("2025-01-01", "2025-06-30", 22),
      spent("2025-01-01", "2025-09-30", 36.5),
      spent("2025-01-01", "2025-12-31", 54),
    ];
    expect(inBillions(rows)).toEqual([10, 12, 14.5, 17.5]);
    expect(inBillions([...rows].reverse())).toEqual([10, 12, 14.5, 17.5]);
    expect(
      new Set(quarterlySpend(rows).map(({ quarter }) => quarter)).size,
    ).toBe(4);
  });

  test("totals start again with each fiscal year", () => {
    expect(
      inBillions([
        spent("2024-07-01", "2024-09-30", 5),
        spent("2024-07-01", "2024-12-31", 11),
        spent("2024-07-01", "2025-03-31", 18),
        spent("2024-07-01", "2025-06-30", 26),
        spent("2025-07-01", "2025-09-30", 9),
        spent("2025-07-01", "2025-12-31", 19),
      ]),
    ).toEqual([5, 6, 7, 8, 9, 10]);
  });

  test("a 52-week fiscal year differences the same way", () => {
    expect(
      inBillions([
        spent("2024-12-29", "2025-03-29", 1),
        spent("2024-12-29", "2025-06-28", 3),
        spent("2024-12-29", "2025-09-27", 6),
        spent("2024-12-29", "2025-12-27", 10),
      ]),
    ).toEqual([1, 2, 3, 4]);
  });

  test("a quarter filed on its own is used as it is", () => {
    expect(
      inBillions([
        spent("2025-01-01", "2025-03-31", 10),
        spent("2025-01-01", "2025-06-30", 22),
        spent("2025-04-01", "2025-06-30", 12.5),
      ]),
    ).toEqual([10, 12.5]);
  });

  test("the same figure repeated in a later filing is one quarter", () => {
    const quarter = spent("2025-01-01", "2025-03-31", 10);
    expect(inBillions([quarter, { ...quarter, filed: "2027-02-01" }])).toEqual([
      10,
    ]);
  });

  test("two quarters are never passed off as one when a total is missing", () => {
    expect(
      inBillions([
        spent("2025-01-01", "2025-03-31", 10),
        spent("2025-01-01", "2025-09-30", 36),
        spent("2025-01-01", "2025-12-31", 54),
      ]),
    ).toEqual([10, 18]);
    expect(inBillions([spent("2025-01-01", "2025-12-31", 54)])).toEqual([]);
  });
});
