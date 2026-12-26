import { describe, expect, test } from "bun:test";
import { references, type Window, windowStarts } from "./performance";

/** 14:30 UTC, the same calendar day in Europe and New York. */
const at = (day: string) => Date.parse(`${day}T14:30:00Z`) / 1000;

type Bar = [day: string, close: number | null];

const DISTANT: Record<Window, string> = {
  "1W": "2000-01-01",
  "1M": "2000-01-01",
  "3M": "2000-01-01",
  "6M": "2000-01-01",
  YTD: "2000-01-01",
  "1Y": "2000-01-01",
};
const measure = (
  bars: Bar[],
  starts: Partial<Record<Window, string>>,
  maxJump?: number,
) =>
  references(
    bars.map(([day]) => at(day)),
    bars.map(([, close]) => close),
    { ...DISTANT, ...starts },
    maxJump,
  );

describe("window starts", () => {
  test("count back from the session by calendar", () => {
    expect(windowStarts("2026-07-15")).toMatchObject({
      "1W": "2026-07-08",
      "1M": "2026-06-15",
      "3M": "2026-04-15",
      "6M": "2026-01-15",
      "1Y": "2025-07-15",
    });
  });

  test("cross into the year before", () => {
    expect(windowStarts("2026-01-05")).toMatchObject({
      "1W": "2025-12-29",
      "1M": "2025-12-05",
      "3M": "2025-10-05",
      "6M": "2025-07-05",
      "1Y": "2025-01-05",
    });
  });

  test("a month without the session's day starts on its last day", () => {
    expect(windowStarts("2026-03-31")["1M"]).toBe("2026-02-28");
    expect(windowStarts("2026-05-31")["3M"]).toBe("2026-02-28");
    expect(windowStarts("2026-08-31")["6M"]).toBe("2026-02-28");
    expect(windowStarts("2028-02-29")["1Y"]).toBe("2027-02-28");
  });

  test("the year to date is measured from last year's final close", () => {
    const starts = windowStarts("2026-07-15");
    const bars: Bar[] = [
      ["2025-12-30", 98],
      ["2025-12-31", 99],
      ["2026-01-02", 101],
      ["2026-07-15", 150],
    ];
    expect(measure(bars, starts)?.closes.YTD).toBe(99);
  });
});

describe("reference closes", () => {
  const week: Bar[] = [
    ["2026-07-06", 10],
    ["2026-07-07", 11],
    ["2026-07-08", 12],
    ["2026-07-09", 13],
    ["2026-07-10", 14],
    ["2026-07-13", 15],
  ];

  test("a window is measured from the close on its start date", () => {
    expect(measure(week, { "1W": "2026-07-08" })?.closes["1W"]).toBe(12);
  });

  test("a start without trading takes the last close before it", () => {
    expect(measure(week, { "1W": "2026-07-12" })?.closes["1W"]).toBe(14);
  });

  test("history starting on the start date is enough, a day later is not", () => {
    const result = measure(week, { "1W": "2026-07-06", "1M": "2026-07-05" });
    expect(result?.closes["1W"]).toBe(10);
    expect(result?.closes["1M"]).toBeNull();
  });

  test("null and zero closes are skipped", () => {
    const bars: Bar[] = [
      ["2026-07-06", 10],
      ["2026-07-07", null],
      ["2026-07-08", 0],
      ["2026-07-09", 13],
      ["2026-07-10", 0],
      ["2026-07-13", null],
    ];
    const result = measure(bars, { "1W": "2026-07-08", "1M": "2026-07-06" });
    expect(result?.closes["1W"]).toBe(10);
    expect(result?.closes["1M"]).toBe(10);
    expect(result?.latest).toBe(13);
  });

  test("history of nothing but unusable closes is not enough", () => {
    const bars: Bar[] = [
      ["2026-07-06", 0],
      ["2026-07-07", null],
      ["2026-07-08", 12],
    ];
    expect(measure(bars, { "1W": "2026-07-07" })).toEqual({
      closes: {
        "1W": null,
        "1M": null,
        "3M": null,
        "6M": null,
        YTD: null,
        "1Y": null,
      },
      latest: 12,
    });
  });

  test("latest is the newest close", () => {
    expect(measure(week, {})?.latest).toBe(15);
  });

  test("no usable close at all gives null", () => {
    expect(measure([], {})).toBeNull();
    expect(
      measure(
        [
          ["2026-07-06", null],
          ["2026-07-07", 0],
        ],
        {},
      ),
    ).toBeNull();
    expect(measure([["2026-07-06", null]], {}, 4)).toBeNull();
  });

  test("a year of history fills every window", () => {
    const bars: Bar[] = [
      ["2025-07-14", 50],
      ["2025-07-15", 51],
      ["2025-12-31", 60],
      ["2026-01-15", 62],
      ["2026-04-14", 70],
      ["2026-04-16", 71],
      ["2026-06-15", 80],
      ["2026-07-08", 90],
      ["2026-07-15", 100],
    ];
    expect(measure(bars, windowStarts("2026-07-15"))).toEqual({
      closes: {
        "1W": 90,
        "1M": 80,
        "3M": 70,
        "6M": 62,
        YTD: 60,
        "1Y": 51,
      },
      latest: 100,
    });
  });
});

describe("changes of unit", () => {
  const starts = {
    "1W": "2026-07-09",
    "1M": "2026-07-08",
    "3M": "2026-07-07",
  };
  const closes = (prices: (number | null)[], maxJump?: number) => {
    const bars = prices.map(
      (close, index): Bar => [`2026-07-0${index + 6}`, close],
    );
    const result = measure(bars, starts, maxJump);
    return (
      result && [
        result.closes["3M"],
        result.closes["1M"],
        result.closes["1W"],
        result.latest,
      ]
    );
  };

  test("a jump up hides everything before it, not the day itself", () => {
    // Pounds become pence: the 8th is the first day in the new unit.
    expect(closes([1, 1.1, 110, 120], 4)).toEqual([null, 110, 120, 120]);
  });

  test("a jump down does the same", () => {
    expect(closes([100, 110, 1.1, 1.2], 4)).toEqual([null, 1.1, 1.2, 1.2]);
  });

  test("a move of exactly the limit is not a change of unit", () => {
    expect(closes([10, 10, 40, 40], 4)).toEqual([10, 40, 40, 40]);
    expect(closes([40, 40, 10, 10], 4)).toEqual([40, 10, 10, 10]);
  });

  test("a move just past the limit is", () => {
    expect(closes([10, 10, 40.1, 40], 4)).toEqual([null, 40.1, 40, 40]);
    expect(closes([40.1, 40.1, 10, 10], 4)).toEqual([null, 10, 10, 10]);
  });

  test("only day-over-day moves count, not a slow climb", () => {
    expect(closes([1, 3, 9, 27], 4)).toEqual([3, 9, 27, 27]);
  });

  test("after several changes only the closes since the last count", () => {
    expect(closes([1, 100, 1, 100], 4)).toEqual([null, null, 100, 100]);
  });

  test("a jump on the newest day leaves only the newest close", () => {
    const bars: Bar[] = [
      ["2026-07-08", 1],
      ["2026-07-09", 1],
      ["2026-07-10", 100],
    ];
    const result = measure(bars, starts, 4);
    expect(result?.closes["1W"]).toBeNull();
    expect(result?.latest).toBe(100);
  });

  test("a jump across a missing close still counts", () => {
    expect(closes([1, null, 100, 100], 4)).toEqual([null, 100, 100, 100]);
    expect(closes([1, 0, 100, 100], 4)).toEqual([null, 100, 100, 100]);
  });

  test("a missing close is not itself a jump", () => {
    expect(closes([10, 0, null, 11], 4)).toEqual([10, 10, 11, 11]);
  });

  test("without a limit every close counts", () => {
    expect(closes([1, 1.1, 110, 120])).toEqual([1.1, 110, 120, 120]);
  });
});
