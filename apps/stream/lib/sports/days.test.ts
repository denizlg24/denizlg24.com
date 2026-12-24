import { describe, expect, test } from "bun:test";

import { dayKey, dayKeys, dayLabel, timeLabel } from "@/lib/sports/days";

const at = (iso: string) => Date.parse(iso);

describe("dayKey", () => {
  test("is the local day, not the UTC one", () => {
    const evening = at("2026-12-24T23:30:00Z");
    expect(dayKey(evening, "UTC")).toBe("2026-12-24");
    expect(dayKey(evening, "Asia/Tokyo")).toBe("2026-12-25");
    expect(dayKey(at("2026-12-24T03:00:00Z"), "America/Los_Angeles")).toBe(
      "2026-12-23",
    );
  });

  test("changes exactly at local midnight", () => {
    // Lisbon is UTC+1 in July.
    expect(dayKey(at("2026-07-04T22:59:59.999Z"), "Europe/Lisbon")).toBe(
      "2026-07-04",
    );
    expect(dayKey(at("2026-07-04T23:00:00.000Z"), "Europe/Lisbon")).toBe(
      "2026-07-05",
    );
  });
});

describe("dayKeys", () => {
  test("starts at the local today and runs over the year end", () => {
    expect(dayKeys(at("2026-12-30T12:00:00Z"), 4, "Europe/Lisbon")).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
  });

  test("returns as many days as asked for", () => {
    const now = at("2026-12-24T12:00:00Z");
    expect(dayKeys(now, 0, "UTC")).toEqual([]);
    expect(dayKeys(now, 1, "UTC")).toEqual(["2026-12-24"]);
  });

  test("does not repeat the 25-hour day when the clocks go back", () => {
    // 00:30 in Lisbon (UTC+1) on the day summer time ends.
    expect(dayKeys(at("2026-10-24T23:30:00Z"), 3, "Europe/Lisbon")).toEqual([
      "2026-10-25",
      "2026-10-26",
      "2026-10-27",
    ]);
  });

  test("does not skip the 23-hour day when the clocks go forward", () => {
    // 23:30 in Lisbon (UTC+0) on the eve of summer time.
    expect(dayKeys(at("2026-03-28T23:30:00Z"), 3, "Europe/Lisbon")).toEqual([
      "2026-03-28",
      "2026-03-29",
      "2026-03-30",
    ]);
  });

  test("handles the zones furthest from UTC", () => {
    const now = at("2026-12-24T10:30:00Z");
    expect(dayKeys(now, 2, "Pacific/Kiritimati")).toEqual([
      "2026-12-25",
      "2026-12-26",
    ]);
    expect(dayKeys(now, 2, "Pacific/Pago_Pago")).toEqual([
      "2026-12-23",
      "2026-12-24",
    ]);
  });

  test("includes a leap day", () => {
    expect(dayKeys(at("2028-02-28T12:00:00Z"), 3, "UTC")).toEqual([
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
    ]);
  });
});

describe("dayLabel", () => {
  test("names today and tomorrow", () => {
    expect(dayLabel("2026-12-24", "2026-12-24")).toBe("Today");
    expect(dayLabel("2026-12-25", "2026-12-24")).toBe("Tomorrow");
    expect(dayLabel("2027-01-01", "2026-12-31")).toBe("Tomorrow");
  });

  test("gives weekday, day and month for any other day", () => {
    expect(dayLabel("2026-12-26", "2026-12-24")).toBe("Sat 26 Dec");
    expect(dayLabel("2027-01-01", "2026-12-24")).toBe("Fri 1 Jan");
    expect(dayLabel("2026-12-23", "2026-12-24")).toBe("Wed 23 Dec");
  });
});

describe("timeLabel", () => {
  test("is the 24-hour local time", () => {
    expect(timeLabel(at("2026-12-26T20:00:00Z"), "Europe/Lisbon")).toBe(
      "20:00",
    );
    expect(timeLabel(at("2026-07-04T19:00:00Z"), "Europe/Lisbon")).toBe(
      "20:00",
    );
    expect(timeLabel(at("2026-12-26T20:00:00Z"), "America/New_York")).toBe(
      "15:00",
    );
  });

  test("pads the morning and writes midnight as 00:00", () => {
    expect(timeLabel(at("2026-12-26T09:05:00Z"), "UTC")).toBe("09:05");
    expect(timeLabel(at("2026-12-26T00:00:00Z"), "UTC")).toBe("00:00");
  });
});
