import { describe, expect, test } from "bun:test";
import { addDays, addMonths, daysBetween, hourIn, todayIn } from "./dates";

describe("addDays", () => {
  test("moves forward, backward and not at all", () => {
    expect(addDays("2026-12-28", 1)).toBe("2026-12-29");
    expect(addDays("2026-12-28", -1)).toBe("2026-12-27");
    expect(addDays("2026-12-28", 0)).toBe("2026-12-28");
  });

  test("crosses months, years and leap days", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  test("is not shifted by daylight saving changes", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
  });
});

describe("daysBetween", () => {
  test("is positive forward, negative backward, zero on the same day", () => {
    expect(daysBetween("2026-12-01", "2026-12-31")).toBe(30);
    expect(daysBetween("2026-12-31", "2026-12-01")).toBe(-30);
    expect(daysBetween("2026-12-01", "2026-12-01")).toBe(0);
  });

  test("counts a normal and a leap year", () => {
    expect(daysBetween("2026-01-01", "2027-01-01")).toBe(365);
    expect(daysBetween("2028-01-01", "2029-01-01")).toBe(366);
  });

  test("undoes addDays", () => {
    for (let days = -800; days <= 800; days += 37) {
      expect(daysBetween("2026-06-15", addDays("2026-06-15", days))).toBe(days);
    }
  });
});

describe("addMonths", () => {
  test("holds the 31st to the last day of a shorter month", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-03-31", 1)).toBe("2026-04-30");
  });

  test("keeps the day when the month has it", () => {
    expect(addMonths("2026-01-31", 2)).toBe("2026-03-31");
    expect(addMonths("2026-05-15", 0)).toBe("2026-05-15");
  });

  test("goes backwards", () => {
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2026-05-15", -2)).toBe("2026-03-15");
  });

  test("crosses years both ways", () => {
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonths("2026-11-30", 15)).toBe("2028-02-29");
    expect(addMonths("2026-01-31", -14)).toBe("2024-11-30");
  });
});

describe("the clock in a timezone", () => {
  test("gives the calendar date there, not in UTC", () => {
    const now = new Date("2026-12-28T23:30:00Z");
    expect(todayIn("UTC", now)).toBe("2026-12-28");
    expect(todayIn("Europe/Copenhagen", now)).toBe("2026-12-29");
    expect(todayIn("America/New_York", now)).toBe("2026-12-28");
    expect(todayIn("America/New_York", new Date("2027-01-01T03:00:00Z"))).toBe(
      "2026-12-31",
    );
  });

  test("gives the hour there, in winter and summer", () => {
    expect(hourIn("Europe/Lisbon", new Date("2026-12-28T08:59:00Z"))).toBe(8);
    expect(hourIn("Europe/Copenhagen", new Date("2026-12-28T08:59:00Z"))).toBe(
      9,
    );
    expect(hourIn("Europe/Copenhagen", new Date("2026-07-01T08:00:00Z"))).toBe(
      10,
    );
  });

  test("calls midnight 0 and the last hour 23", () => {
    expect(hourIn("UTC", new Date("2026-12-28T00:00:00Z"))).toBe(0);
    expect(hourIn("Europe/Copenhagen", new Date("2026-12-28T23:10:00Z"))).toBe(
      0,
    );
    expect(hourIn("UTC", new Date("2026-12-28T23:59:59Z"))).toBe(23);
  });
});
