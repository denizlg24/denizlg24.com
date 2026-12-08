import { describe, expect, test } from "bun:test";

import {
  describeAction,
  formatBytes,
  operationVerb,
  shortAge,
  shortDuration,
} from "./format";
import { DAY, HOUR, iso, MINUTE, NOW, SECOND } from "./test-fixtures";

const RELATIVE = /^(now|in )?\d*[mhdw]?$/;

describe("shortAge", () => {
  test("under 45 seconds reads now", () => {
    expect(shortAge(iso(NOW), NOW)).toBe("now");
    expect(shortAge(iso(NOW - 10 * SECOND), NOW)).toBe("now");
    expect(shortAge(iso(NOW - 44 * SECOND), NOW)).toBe("now");
  });

  test("from 45 seconds it reads a non-zero number of minutes", () => {
    const label = shortAge(iso(NOW - 45 * SECOND), NOW);
    expect(label).not.toBe("now");
    expect(label).toMatch(/^[1-9]\d*m$/);
  });

  test("minutes read m", () => {
    expect(shortAge(iso(NOW - 5 * MINUTE), NOW)).toBe("5m");
  });

  test("hours read h", () => {
    expect(shortAge(iso(NOW - 3 * HOUR), NOW)).toBe("3h");
  });

  test("days read d", () => {
    expect(shortAge(iso(NOW - 4 * DAY), NOW)).toBe("4d");
  });

  test("weeks read w", () => {
    expect(shortAge(iso(NOW - 21 * DAY), NOW)).toBe("3w");
    expect(shortAge(iso(NOW - 42 * DAY), NOW)).toBe("6w");
  });

  test("the unit grows with the age", () => {
    const units = [5 * MINUTE, 3 * HOUR, 4 * DAY, 21 * DAY].map((age) =>
      shortAge(iso(NOW - age), NOW).slice(-1),
    );
    expect(units).toEqual(["m", "h", "d", "w"]);
  });

  test("a time long past reads as an absolute date", () => {
    const label = shortAge("2024-03-03T12:00:00.000Z", NOW);
    expect(label).not.toMatch(RELATIVE);
    expect(label).toContain("Mar");
    expect(label).toContain("3");
  });

  test("a future time reads in …", () => {
    expect(shortAge(iso(NOW + 2 * DAY), NOW)).toBe("in 2d");
    expect(shortAge(iso(NOW + 3 * HOUR), NOW)).toBe("in 3h");
  });
});

describe("shortDuration", () => {
  test.each([
    [1200, "1.2s"],
    [48 * SECOND, "48s"],
    [3 * MINUTE + 4 * SECOND, "3m 4s"],
    [2 * HOUR + 5 * MINUTE, "2h 5m"],
  ])("%d ms reads %s", (ms, label) => {
    expect(shortDuration(ms)).toBe(label);
  });
});

describe("describeAction", () => {
  test("reads the resource type of a put", () => {
    const description = describeAction("Deniz.Web/sites/put");
    expect(description.type).toBe("Deniz.Web/sites");
    expect(description.failed).toBe(false);
    expect(description.verb.length).toBeGreaterThan(0);
    expect(description.verb).toBe(description.verb.toLowerCase());
  });

  test("reads a child resource type", () => {
    expect(describeAction("Deniz.Web/sites/domains/delete").type).toBe(
      "Deniz.Web/sites/domains",
    );
    expect(describeAction("Deniz.KeyVault/vaults/secrets/put").type).toBe(
      "Deniz.KeyVault/vaults/secrets",
    );
  });

  test(":failed marks the action failed and keeps type and verb", () => {
    const ok = describeAction("Deniz.Web/sites/put");
    const failed = describeAction("Deniz.Web/sites/put:failed");
    expect(failed.failed).toBe(true);
    expect(failed.type).toBe("Deniz.Web/sites");
    expect(failed.verb).toBe(ok.verb);
  });

  test("put and delete read as different verbs", () => {
    expect(describeAction("Deniz.Web/sites/put").verb).not.toBe(
      describeAction("Deniz.Web/sites/delete").verb,
    );
  });

  test("the verb does not depend on the resource type", () => {
    expect(describeAction("Deniz.Data/postgresDatabases/put").verb).toBe(
      describeAction("Deniz.Web/sites/put").verb,
    );
  });

  test("an unknown type reads as no type", () => {
    expect(describeAction("Deniz.Foo/bars/put").type).toBeNull();
  });

  test("locks/ReadOnly/put reads locked ReadOnly with no type", () => {
    const description = describeAction("locks/ReadOnly/put");
    expect(description.verb).toBe("locked ReadOnly");
    expect(description.type).toBeNull();
    expect(description.failed).toBe(false);
  });

  test("a lock delete names its level and differs from the put", () => {
    const removed = describeAction("locks/CanNotDelete/delete");
    expect(removed.verb).toContain("CanNotDelete");
    expect(removed.verb).not.toBe(
      describeAction("locks/CanNotDelete/put").verb,
    );
    expect(removed.type).toBeNull();
    expect(removed.failed).toBe(false);
  });

  test("a failed lock action is failed", () => {
    expect(describeAction("locks/ReadOnly/put:failed").failed).toBe(true);
  });
});

describe("operationVerb", () => {
  test("is a capitalised label", () => {
    for (const action of ["Deniz.Web/sites/put", "Deniz.Web/sites/delete"]) {
      const verb = operationVerb(action);
      expect(verb).toMatch(/^[A-Z]/);
    }
  });

  test("a :qualifier on the last segment is ignored", () => {
    expect(operationVerb("Deniz.KeyVault/vaults/secrets/reveal:v1")).toBe(
      operationVerb("Deniz.KeyVault/vaults/secrets/reveal"),
    );
  });

  test("reveal reads Reveal, with or without a qualifier", () => {
    expect(operationVerb("Deniz.KeyVault/vaults/secrets/reveal")).toBe(
      "Reveal",
    );
    expect(operationVerb("Deniz.KeyVault/vaults/secrets/reveal:v1")).toBe(
      "Reveal",
    );
  });

  test("a qualified put reads the same as a plain put", () => {
    expect(operationVerb("Deniz.Web/sites/put:failed")).toBe(
      operationVerb("Deniz.Web/sites/put"),
    );
  });

  test("put and delete read differently", () => {
    expect(operationVerb("Deniz.Web/sites/put")).not.toBe(
      operationVerb("Deniz.Web/sites/delete"),
    );
  });
});

describe("formatBytes", () => {
  test("zero is 0 B", () => {
    expect(formatBytes(0)).toBe("0 B");
  });

  test("bytes have no decimals", () => {
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(999)).toBe("999 B");
  });

  test("below 10 in KB and up there is one decimal", () => {
    expect(formatBytes(4148)).toBe("4.1 KB");
  });

  test("at 10 and up there are no decimals", () => {
    expect(formatBytes(15000)).toBe("15 KB");
    expect(formatBytes(11_400_000)).toBe("11 MB");
    expect(formatBytes(12_400_000_000)).toBe("12 GB");
  });

  test.each([
    ["negative", -1],
    ["NaN", Number.NaN],
    ["infinite", Number.POSITIVE_INFINITY],
    ["negative infinite", Number.NEGATIVE_INFINITY],
  ])("%s input reads as a dash", (_label, bytes) => {
    expect(formatBytes(bytes)).toBe("—");
  });
});
