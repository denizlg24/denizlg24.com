import { afterEach, describe, expect, test } from "bun:test";
import { formatDate, splitTitle } from "./format";

const originalZone = process.env.TZ;

afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

describe("formatDate", () => {
  test.each([
    ["2026-12-01T10:00:00.000Z", "1 Dec 2026"],
    ["2026-01-31T10:00:00.000Z", "31 Jan 2026"],
    ["2024-02-29T10:00:00.000Z", "29 Feb 2024"],
    ["2026-05-09T10:00:00.000Z", "9 May 2026"],
  ])("formats %s as %s", (iso, expected) => {
    expect(formatDate(iso)).toBe(expected);
  });

  test("reads a date without a time as that day", () => {
    expect(formatDate("2026-12-01")).toBe("1 Dec 2026");
  });

  test("keeps the UTC day where the local day is still the previous one", () => {
    process.env.TZ = "America/Los_Angeles";
    const iso = "2026-12-01T00:00:00.000Z";
    expect(new Date(iso).getDate()).toBe(30);

    expect(formatDate(iso)).toBe("1 Dec 2026");
  });

  test("keeps the UTC year where the local year has already changed", () => {
    process.env.TZ = "Pacific/Auckland";
    const iso = "2026-12-31T23:59:59.999Z";
    expect(new Date(iso).getFullYear()).toBe(2027);

    expect(formatDate(iso)).toBe("31 Dec 2026");
  });
});

describe("splitTitle", () => {
  test("separates the name from a capitalised tagline", () => {
    const { name, tagline } = splitTitle("Forge — deploys from a push");

    expect(name).toBe("Forge");
    expect(tagline).toBe("Deploys from a push");
  });

  test("changes only the tagline's first letter", () => {
    const { name, tagline } = splitTitle("dz — a CLI for the Cloud");

    expect(name).toBe("dz");
    expect(tagline).toBe("A CLI for the Cloud");
  });

  test("capitalises an accented first letter", () => {
    expect(splitTitle("Envoy — état des lieux").tagline).toBe("État des lieux");
  });

  test("splits on the first separator only", () => {
    const { name, tagline } = splitTitle("Macros — food — and more");

    expect(name).toBe("Macros");
    expect(tagline).toBe("Food — and more");
  });

  test.each(["Forge", "Forge - deploys", "Forge—deploys", ""])(
    "has no tagline in %p",
    (title) => {
      const { name, tagline } = splitTitle(title);

      expect(name).toBe(title);
      expect(tagline).toBeUndefined();
    },
  );
});
