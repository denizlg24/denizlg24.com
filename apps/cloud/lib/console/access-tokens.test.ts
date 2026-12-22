import { describe, expect, test } from "bun:test";

import type { AccessToken } from "@repo/schemas/platform";

import {
  draftExpiryDays,
  EXPIRING_WITHIN_DAYS,
  formatExpiry,
  previewExpiry,
  type TokenDraft,
  tokenCurlLine,
  tokenEnvLine,
  tokenSortValue,
  tokenStatus,
  validateDraft,
} from "./access-tokens";
import { DAY, HOUR, iso, MINUTE, NOW, SECOND } from "./test-fixtures";

// NOW is 2026-06-15T12:00:00Z. Absolute dates below are pinned at 12:00Z so
// the calendar day is the same in any timezone within ±11h.

function draft(overrides: Partial<TokenDraft> = {}): TokenDraft {
  return {
    name: "ci",
    scope: "read",
    preset: "30",
    customDays: "",
    ...overrides,
  };
}

function token(overrides: Partial<AccessToken> = {}): AccessToken {
  return {
    id: "6f1c2b8e-1d2a-4b7a-9c1e-2f3a4b5c6d7e",
    name: "Deploy CI",
    prefix: "dzp_ab12",
    scope: "write",
    createdAt: "2026-05-01T08:30:00.000Z",
    expiresAt: "2026-09-01T00:00:00.000Z",
    lastUsedAt: "2026-06-10T17:45:00.000Z",
    ...overrides,
  };
}

describe("EXPIRING_WITHIN_DAYS", () => {
  test("the expiring window is seven days", () => {
    expect(EXPIRING_WITHIN_DAYS).toBe(7);
  });
});

describe("tokenStatus", () => {
  test("a token without expiry is active", () => {
    expect(tokenStatus({ expiresAt: null }, NOW)).toBe("active");
  });

  test("an unparseable expiry is active", () => {
    expect(tokenStatus({ expiresAt: "not a date" }, NOW)).toBe("active");
  });

  test("a token expiring exactly now is expired", () => {
    expect(tokenStatus({ expiresAt: iso(NOW) }, NOW)).toBe("expired");
  });

  test("a token that expired a moment ago is expired", () => {
    expect(tokenStatus({ expiresAt: iso(NOW - 1) }, NOW)).toBe("expired");
  });

  test("a token that expired long ago is expired", () => {
    expect(tokenStatus({ expiresAt: iso(NOW - 400 * DAY) }, NOW)).toBe(
      "expired",
    );
  });

  test("a token expiring a moment from now is expiring", () => {
    expect(tokenStatus({ expiresAt: iso(NOW + 1) }, NOW)).toBe("expiring");
  });

  test("a token expiring in three days is expiring", () => {
    expect(tokenStatus({ expiresAt: iso(NOW + 3 * DAY) }, NOW)).toBe(
      "expiring",
    );
  });

  test("a token expiring exactly seven days from now is expiring", () => {
    expect(tokenStatus({ expiresAt: iso(NOW + 7 * DAY) }, NOW)).toBe(
      "expiring",
    );
  });

  test("a token expiring just past seven days is active", () => {
    expect(tokenStatus({ expiresAt: iso(NOW + 7 * DAY + 1) }, NOW)).toBe(
      "active",
    );
  });

  test("a token expiring in eight days is active", () => {
    expect(tokenStatus({ expiresAt: iso(NOW + 8 * DAY) }, NOW)).toBe("active");
  });
});

describe("formatExpiry", () => {
  test("no expiry reads Never", () => {
    expect(formatExpiry(null, NOW)).toBe("Never");
  });

  test("an unparseable expiry reads as a dash", () => {
    expect(formatExpiry("garbage", NOW)).toBe("—");
  });

  test("an expiry exactly now reads Expired", () => {
    expect(formatExpiry(iso(NOW), NOW)).toBe("Expired");
  });

  test("a past expiry reads Expired", () => {
    expect(formatExpiry(iso(NOW - 5 * DAY), NOW)).toBe("Expired");
  });

  test("more than seven days ahead in the same year shows month and day", () => {
    expect(formatExpiry("2026-07-15T12:00:00.000Z", NOW)).toBe("Jul 15");
  });

  test("the short date uses a single-digit day without padding", () => {
    expect(formatExpiry("2026-09-08T12:00:00.000Z", NOW)).toBe("Sep 8");
  });

  test("a date in another year carries the year", () => {
    expect(formatExpiry("2027-03-08T12:00:00.000Z", NOW)).toBe("Mar 8, 2027");
  });

  test("just past seven days ahead switches to the absolute date", () => {
    // NOW + 7d + 1h = 2026-06-22T13:00Z.
    expect(formatExpiry(iso(NOW + 7 * DAY + HOUR), NOW)).toBe("Jun 22");
  });

  test("exactly seven days ahead reads in 7d", () => {
    expect(formatExpiry(iso(NOW + 7 * DAY), NOW)).toBe("in 7d");
  });

  test("whole days are floored", () => {
    expect(formatExpiry(iso(NOW + 3 * DAY + 23 * HOUR), NOW)).toBe("in 3d");
  });

  test("exactly one day ahead reads in 1d", () => {
    expect(formatExpiry(iso(NOW + DAY), NOW)).toBe("in 1d");
  });

  test("just under a day ahead reads in hours", () => {
    expect(formatExpiry(iso(NOW + DAY - 1), NOW)).toBe("in 23h");
  });

  test("hours are floored", () => {
    expect(formatExpiry(iso(NOW + 5 * HOUR + 59 * MINUTE), NOW)).toBe("in 5h");
  });

  test("exactly one hour ahead reads in 1h", () => {
    expect(formatExpiry(iso(NOW + HOUR), NOW)).toBe("in 1h");
  });

  test("just under an hour ahead reads in minutes", () => {
    expect(formatExpiry(iso(NOW + HOUR - 1), NOW)).toBe("in 59m");
  });

  test("minutes are floored", () => {
    expect(formatExpiry(iso(NOW + 12 * MINUTE + 50 * SECOND), NOW)).toBe(
      "in 12m",
    );
  });

  test("under a minute ahead still reads in 1m", () => {
    expect(formatExpiry(iso(NOW + 30 * SECOND), NOW)).toBe("in 1m");
  });

  test("a millisecond ahead reads in 1m", () => {
    expect(formatExpiry(iso(NOW + 1), NOW)).toBe("in 1m");
  });
});

describe("previewExpiry", () => {
  test("no expiry previews as Never expires", () => {
    expect(previewExpiry(null, NOW)).toBe("Never expires");
  });

  test("thirty days previews the absolute date", () => {
    // 2026-06-15 + 30 days = 2026-07-15.
    expect(previewExpiry(30, NOW)).toBe("Expires Jul 15");
  });

  test("ninety days previews the absolute date", () => {
    // 2026-06-15 + 90 days = 2026-09-13.
    expect(previewExpiry(90, NOW)).toBe("Expires Sep 13");
  });

  test("a year previews the date with next year's number", () => {
    // 2026-06-15 + 365 days = 2027-06-15 (no leap day in between).
    expect(previewExpiry(365, NOW)).toBe("Expires Jun 15, 2027");
  });

  test("the maximum of 3650 days previews a date ten years out", () => {
    // 3650 days from 2026-06-15 crosses leap days 2028, 2032 and 2036 -> 2036-06-12.
    expect(previewExpiry(3650, NOW)).toBe("Expires Jun 12, 2036");
  });
});

describe("draftExpiryDays", () => {
  test("never gives null", () => {
    expect(draftExpiryDays(draft({ preset: "never" }))).toBeNull();
  });

  test.each([
    ["7", 7],
    ["30", 30],
    ["90", 90],
    ["365", 365],
  ] as const)("preset %s gives %d", (preset, days) => {
    expect(draftExpiryDays(draft({ preset }))).toBe(days);
  });

  test("a preset ignores whatever is in the custom field", () => {
    expect(draftExpiryDays(draft({ preset: "90", customDays: "12" }))).toBe(90);
  });

  test("custom parses whole-number text", () => {
    expect(draftExpiryDays(draft({ preset: "custom", customDays: "45" }))).toBe(
      45,
    );
  });

  test("custom trims surrounding whitespace before parsing", () => {
    expect(
      draftExpiryDays(draft({ preset: "custom", customDays: "  14 \t" })),
    ).toBe(14);
  });

  test("custom with leading zeros parses as the integer", () => {
    expect(
      draftExpiryDays(draft({ preset: "custom", customDays: "007" })),
    ).toBe(7);
  });

  test("custom zero parses as 0", () => {
    expect(draftExpiryDays(draft({ preset: "custom", customDays: "0" }))).toBe(
      0,
    );
  });

  test.each([
    [""],
    ["abc"],
    ["4.5"],
    ["-3"],
    ["+3"],
    ["1e3"],
    ["12 days"],
    ["1 2"],
    ["0x10"],
  ])("custom text that is not all digits (%p) gives NaN", (customDays) => {
    expect(
      Number.isNaN(draftExpiryDays(draft({ preset: "custom", customDays }))),
    ).toBe(true);
  });
});

describe("validateDraft", () => {
  test("a valid draft produces the trimmed request with no errors", () => {
    const result = validateDraft(
      draft({ name: "  deploy bot  ", scope: "write", preset: "30" }),
      [],
    );
    expect(result.errors).toEqual({});
    expect(result.request).toEqual({
      name: "deploy bot",
      scope: "write",
      expiresInDays: 30,
    });
    expect(result.nameInUse).toBe(false);
  });

  test("a never-expiring draft requests no expiry", () => {
    const result = validateDraft(draft({ preset: "never" }), []);
    expect(result.request).toEqual({
      name: "ci",
      scope: "read",
      expiresInDays: null,
    });
  });

  test("a custom draft requests the parsed day count", () => {
    const result = validateDraft(
      draft({ preset: "custom", customDays: " 120 " }),
      [],
    );
    expect(result.errors).toEqual({});
    expect(result.request?.expiresInDays).toBe(120);
  });

  test("a blank name is Required", () => {
    const result = validateDraft(draft({ name: "" }), []);
    expect(result.errors.name).toBe("Required");
    expect(result.request).toBeNull();
  });

  test("a whitespace-only name is Required", () => {
    const result = validateDraft(draft({ name: "   \t " }), []);
    expect(result.errors.name).toBe("Required");
    expect(result.request).toBeNull();
  });

  test("a 64-character name is accepted", () => {
    const name = "a".repeat(64);
    const result = validateDraft(draft({ name }), []);
    expect(result.errors.name).toBeUndefined();
    expect(result.request?.name).toBe(name);
  });

  test("a 65-character name is too long", () => {
    const result = validateDraft(draft({ name: "a".repeat(65) }), []);
    expect(result.errors.name).toBe("64 characters at most");
    expect(result.request).toBeNull();
  });

  test("name length is measured after trimming", () => {
    const result = validateDraft(draft({ name: `  ${"b".repeat(64)}  ` }), []);
    expect(result.errors.name).toBeUndefined();
    expect(result.request?.name).toBe("b".repeat(64));
  });

  test("an empty custom expiry is Required", () => {
    const result = validateDraft(
      draft({ preset: "custom", customDays: "" }),
      [],
    );
    expect(result.errors.expiresInDays).toBe("Required");
    expect(result.request).toBeNull();
  });

  test.each([["0"], ["3651"], ["99999"], ["abc"], ["4.5"], ["-1"]])(
    "an invalid custom expiry (%p) reads 1–3650 days",
    (customDays) => {
      const result = validateDraft(draft({ preset: "custom", customDays }), []);
      expect(result.errors.expiresInDays).toBe("1–3650 days");
      expect(result.request).toBeNull();
    },
  );

  test("a custom expiry of one day is accepted", () => {
    const result = validateDraft(
      draft({ preset: "custom", customDays: "1" }),
      [],
    );
    expect(result.errors).toEqual({});
    expect(result.request?.expiresInDays).toBe(1);
  });

  test("a custom expiry of 3650 days is accepted", () => {
    const result = validateDraft(
      draft({ preset: "custom", customDays: "3650" }),
      [],
    );
    expect(result.errors).toEqual({});
    expect(result.request?.expiresInDays).toBe(3650);
  });

  test("a name error and an expiry error are reported together", () => {
    const result = validateDraft(
      draft({ name: " ", preset: "custom", customDays: "0" }),
      [],
    );
    expect(result.errors).toEqual({
      name: "Required",
      expiresInDays: "1–3650 days",
    });
    expect(result.request).toBeNull();
  });

  test("the custom field is ignored when a preset is chosen", () => {
    const result = validateDraft(
      draft({ preset: "7", customDays: "nonsense" }),
      [],
    );
    expect(result.errors).toEqual({});
    expect(result.request?.expiresInDays).toBe(7);
  });

  test("a name matching an existing one case-insensitively is flagged in use", () => {
    const result = validateDraft(draft({ name: "  deploy CI " }), [
      "Laptop",
      "Deploy CI",
    ]);
    expect(result.nameInUse).toBe(true);
  });

  test("a name in use does not block the request", () => {
    const result = validateDraft(draft({ name: "laptop" }), ["Laptop"]);
    expect(result.nameInUse).toBe(true);
    expect(result.errors).toEqual({});
    expect(result.request).toEqual({
      name: "laptop",
      scope: "read",
      expiresInDays: 30,
    });
  });

  test("a name that only shares a prefix is not in use", () => {
    const result = validateDraft(draft({ name: "deploy" }), ["deploy-ci"]);
    expect(result.nameInUse).toBe(false);
  });

  test("no existing names means nothing is in use", () => {
    expect(validateDraft(draft({ name: "anything" }), []).nameInUse).toBe(
      false,
    );
  });
});

describe("tokenEnvLine", () => {
  test("exports the API URL and the token on one line", () => {
    expect(tokenEnvLine("https://api.example.test", "dzp_secret")).toBe(
      "export DENIZ_API_URL=https://api.example.test DENIZ_TOKEN=dzp_secret",
    );
  });
});

describe("tokenCurlLine", () => {
  test("calls the resource group list with a bearer header", () => {
    expect(tokenCurlLine("https://api.example.test", "dzp_secret")).toBe(
      'curl -H "Authorization: Bearer dzp_secret" https://api.example.test/platform/v1/resourceGroups',
    );
  });
});

describe("tokenSortValue", () => {
  test("name sorts by the lowercased name", () => {
    expect(tokenSortValue(token({ name: "Deploy CI" }), "name")).toBe(
      "deploy ci",
    );
  });

  test("created sorts by the creation time in epoch ms", () => {
    expect(
      tokenSortValue(
        token({ createdAt: "2026-05-01T08:30:00.000Z" }),
        "created",
      ),
    ).toBe(Date.UTC(2026, 4, 1, 8, 30));
  });

  test("used sorts by the last use in epoch ms", () => {
    expect(
      tokenSortValue(token({ lastUsedAt: "2026-06-10T17:45:00.000Z" }), "used"),
    ).toBe(Date.UTC(2026, 5, 10, 17, 45));
  });

  test("a token never used sorts as null", () => {
    expect(tokenSortValue(token({ lastUsedAt: null }), "used")).toBeNull();
  });

  test("expires sorts by the expiry in epoch ms", () => {
    expect(
      tokenSortValue(
        token({ expiresAt: "2026-09-01T00:00:00.000Z" }),
        "expires",
      ),
    ).toBe(Date.UTC(2026, 8, 1));
  });

  test("a token without expiry sorts as null", () => {
    expect(tokenSortValue(token({ expiresAt: null }), "expires")).toBeNull();
  });

  test("an offset timestamp is converted to the same instant", () => {
    expect(
      tokenSortValue(
        token({ createdAt: "2026-05-01T10:30:00+02:00" }),
        "created",
      ),
    ).toBe(Date.UTC(2026, 4, 1, 8, 30));
  });
});
