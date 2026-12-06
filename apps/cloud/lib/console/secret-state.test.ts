import { describe, expect, test } from "bun:test";

import {
  dateToInstant,
  EXPIRY_WINDOW_DAYS,
  expiryState,
  instantToDate,
  revealRemaining,
} from "./secret-state";
import { DAY, iso, MINUTE, NOW, SECOND } from "./test-fixtures";

describe("expiryState", () => {
  test("the default window is 14 days", () => {
    expect(EXPIRY_WINDOW_DAYS).toBe(14);
  });

  test("no expiry is never", () => {
    expect(expiryState(null, NOW)).toBe("never");
  });

  test.each(["", "garbage", "2026-13-45T99:00:00Z"])(
    "an unparseable expiry %p is never",
    (value) => {
      expect(expiryState(value, NOW)).toBe("never");
    },
  );

  test("expiring exactly now is expired", () => {
    expect(expiryState(iso(NOW), NOW)).toBe("expired");
  });

  test("an expiry in the past is expired", () => {
    expect(expiryState(iso(NOW - 1), NOW)).toBe("expired");
    expect(expiryState(iso(NOW - 400 * DAY), NOW)).toBe("expired");
  });

  test("an expiry inside the default window is expiring", () => {
    expect(expiryState(iso(NOW + 1), NOW)).toBe("expiring");
    expect(expiryState(iso(NOW + 7 * DAY), NOW)).toBe("expiring");
    expect(expiryState(iso(NOW + 14 * DAY - MINUTE), NOW)).toBe("expiring");
  });

  test("an expiry past the default window is later", () => {
    expect(expiryState(iso(NOW + 14 * DAY + MINUTE), NOW)).toBe("later");
    expect(expiryState(iso(NOW + 365 * DAY), NOW)).toBe("later");
  });

  test("a custom window moves the boundary", () => {
    expect(expiryState(iso(NOW + 2 * DAY), NOW, 3)).toBe("expiring");
    expect(expiryState(iso(NOW + 4 * DAY), NOW, 3)).toBe("later");
    expect(expiryState(iso(NOW + 20 * DAY), NOW, 30)).toBe("expiring");
  });
});

describe("revealRemaining", () => {
  const duration = 30 * SECOND;

  test("the full duration at the moment of reveal", () => {
    expect(revealRemaining(NOW, NOW, duration)).toBe(30);
  });

  test("rounds a partial second up", () => {
    expect(revealRemaining(NOW, NOW + 1, duration)).toBe(30);
    expect(revealRemaining(NOW, NOW + 999, duration)).toBe(30);
    expect(revealRemaining(NOW, NOW + 1000, duration)).toBe(29);
    expect(revealRemaining(NOW, NOW + 29_001, duration)).toBe(1);
  });

  test("is zero when the reveal has just run out", () => {
    expect(revealRemaining(NOW, NOW + duration, duration)).toBe(0);
  });

  test("is never negative", () => {
    expect(revealRemaining(NOW, NOW + duration + 1, duration)).toBe(0);
    expect(revealRemaining(NOW, NOW + 10 * MINUTE, duration)).toBe(0);
  });

  test("is a whole number", () => {
    for (const elapsed of [0, 1, 250, 1500, 12_345, 29_999]) {
      expect(
        Number.isInteger(revealRemaining(NOW, NOW + elapsed, duration)),
      ).toBe(true);
    }
  });
});

describe("dateToInstant", () => {
  test("a day is local midnight as an ISO instant", () => {
    expect(dateToInstant("2026-06-15")).toBe(
      new Date(2026, 5, 15, 0, 0, 0, 0).toISOString(),
    );
    expect(dateToInstant("2027-01-01")).toBe(
      new Date(2027, 0, 1, 0, 0, 0, 0).toISOString(),
    );
  });

  test("a winter day is local midnight too", () => {
    expect(dateToInstant("2026-12-31")).toBe(
      new Date(2026, 11, 31, 0, 0, 0, 0).toISOString(),
    );
  });

  test("empty input is null", () => {
    expect(dateToInstant("")).toBeNull();
    expect(dateToInstant(undefined)).toBeNull();
  });

  test.each(["garbage", "15/06/2026", "2026-06", "2026/06/15"])(
    "malformed input %p is null",
    (value) => {
      expect(dateToInstant(value)).toBeNull();
    },
  );
});

describe("instantToDate", () => {
  test("an instant is its local yyyy-MM-dd", () => {
    expect(instantToDate(new Date(2026, 5, 15, 13, 30).toISOString())).toBe(
      "2026-06-15",
    );
  });

  test("uses the local day near midnight on either side", () => {
    expect(instantToDate(new Date(2026, 5, 15, 0, 30).toISOString())).toBe(
      "2026-06-15",
    );
    expect(instantToDate(new Date(2026, 5, 15, 23, 30).toISOString())).toBe(
      "2026-06-15",
    );
  });

  test("pads month and day", () => {
    expect(instantToDate(new Date(2026, 0, 5, 12, 0).toISOString())).toBe(
      "2026-01-05",
    );
  });

  test("null is undefined", () => {
    expect(instantToDate(null)).toBeUndefined();
  });

  test("an invalid instant is undefined", () => {
    expect(instantToDate("garbage")).toBeUndefined();
    expect(instantToDate("")).toBeUndefined();
  });

  test.each(["2026-06-15", "2026-01-01", "2026-12-31", "2028-02-29"])(
    "round-trips %s through dateToInstant",
    (day) => {
      expect(instantToDate(dateToInstant(day))).toBe(day);
    },
  );
});
