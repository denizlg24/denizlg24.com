import { describe, expect, test } from "bun:test";
import { envelopeDate } from "./email";

function instantOf(value: string | Date | undefined): number | undefined {
  const result = envelopeDate(value);
  if (result === undefined) return undefined;
  expect(result).toBeInstanceOf(Date);
  return result.getTime();
}

describe("envelopeDate", () => {
  test("a missing envelope date stays missing", () => {
    expect(envelopeDate(undefined)).toBeUndefined();
  });

  test("a valid Date keeps its instant", () => {
    const at = Date.UTC(2026, 11, 1, 10, 15, 0);
    expect(instantOf(new Date(at))).toBe(at);
  });

  test("the Unix epoch is a valid instant, not a missing one", () => {
    expect(instantOf(new Date(0))).toBe(0);
  });

  test("an invalid Date yields nothing", () => {
    expect(envelopeDate(new Date("x"))).toBeUndefined();
  });

  test("an RFC 2822 string in UTC parses to that instant", () => {
    expect(instantOf("Tue, 1 Dec 2026 10:15:00 +0000")).toBe(
      Date.UTC(2026, 11, 1, 10, 15, 0),
    );
  });

  test("an RFC 2822 string honours its zone offset", () => {
    expect(instantOf("Tue, 1 Dec 2026 10:15:00 +0100")).toBe(
      Date.UTC(2026, 11, 1, 9, 15, 0),
    );
    expect(instantOf("Tue, 1 Dec 2026 10:15:00 -0500")).toBe(
      Date.UTC(2026, 11, 1, 15, 15, 0),
    );
  });

  test("an ISO 8601 UTC string parses to that instant", () => {
    expect(instantOf("2026-12-01T10:15:00Z")).toBe(
      Date.UTC(2026, 11, 1, 10, 15, 0),
    );
  });

  test("an ISO 8601 string keeps milliseconds and its offset", () => {
    expect(instantOf("2026-12-01T10:15:00.250+02:00")).toBe(
      Date.UTC(2026, 11, 1, 8, 15, 0, 250),
    );
  });

  test("an unparseable string yields nothing", () => {
    expect(envelopeDate("not a date")).toBeUndefined();
  });

  test("an empty string yields nothing", () => {
    expect(envelopeDate("")).toBeUndefined();
  });

  test("never throws on malformed input", () => {
    const inputs: (string | Date | undefined)[] = [
      "",
      " ",
      "not a date",
      "Tue, 99 Foo 2026 25:61:00 +9999",
      "2026-13-45T99:99:99Z",
      "\u0000",
      new Date(Number.NaN),
      new Date("x"),
      undefined,
    ];
    for (const input of inputs) {
      expect(() => envelopeDate(input)).not.toThrow();
    }
  });

  test("malformed dates in either form yield nothing", () => {
    expect(envelopeDate("2026-13-45T99:99:99Z")).toBeUndefined();
    expect(envelopeDate(new Date(Number.NaN))).toBeUndefined();
  });
});
