import { describe, expect, test } from "bun:test";
import { sfSymbol } from "./symbols";

describe("sfSymbol", () => {
  test("returns undefined for no name", () => {
    expect(sfSymbol(undefined)).toBeUndefined();
  });

  test("returns undefined for an empty name", () => {
    expect(sfSymbol("")).toBeUndefined();
  });

  test("passes through a single-word symbol name", () => {
    expect(sfSymbol("calendar")).toBe("calendar");
  });

  test("passes through a dotted symbol name", () => {
    expect(sfSymbol("envelope.fill")).toBe("envelope.fill");
  });

  test("passes through a multi-part symbol name with digits", () => {
    expect(sfSymbol("chart.line.uptrend.xyaxis")).toBe(
      "chart.line.uptrend.xyaxis",
    );
    expect(sfSymbol("person.2.fill")).toBe("person.2.fill");
  });

  test("rejects a name containing spaces", () => {
    expect(sfSymbol("hello world")).toBeUndefined();
  });

  test("rejects a capitalised phrase with spaces", () => {
    expect(sfSymbol("Calendar Event")).toBeUndefined();
  });

  test("rejects long punctuation garbage", () => {
    expect(sfSymbol("x9$#!?".repeat(40))).toBeUndefined();
  });
});
