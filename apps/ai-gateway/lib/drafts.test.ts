import { describe, expect, test } from "bun:test";
import type { ModelParams } from "@repo/llm-core/contract";
import {
  draftParams,
  numberText,
  PARAMS,
  paramIssue,
  paramsDraft,
  parseNumber,
} from "./drafts";

describe("a typed number", () => {
  test.each([
    ["0", 0],
    ["42", 42],
    ["-2", -2],
    ["0.7", 0.7],
    ["200k", 200_000],
    ["1.5M", 1_500_000],
    ["1,000", 1000],
    ["1,234,567", 1_234_567],
    ["1.1M", 1_100_000],
    ["2.3M", 2_300_000],
    ["8.2k", 8200],
    ["1.001k", 1001],
  ])("%s is %d", (text, value) => {
    expect(parseNumber(text)).toBe(value);
  });

  test("is null when empty", () => {
    expect(parseNumber("")).toBeNull();
  });

  test.each(["abc", "k", "1.2.3", "12x", "--1"])("%s is not one", (text) => {
    expect(parseNumber(text)).toBeNaN();
  });

  test("reads back what was printed", () => {
    for (const value of [
      0, 1, 0.05, -1.5, 999, 1000, 8192, 262_144, 1_048_576, 1_234_567, 200_000,
      1_500_000,
    ]) {
      expect(parseNumber(numberText(value))).toBe(value);
    }
    expect(numberText(null)).toBe("");
    expect(numberText(undefined)).toBe("");
  });
});

describe("a parameter draft", () => {
  test("gives back the parameters it was made from", () => {
    const all: ModelParams = {
      temperature: 0.7,
      top_p: 0.95,
      top_k: 40,
      min_p: 0.05,
      presence_penalty: -1.5,
      frequency_penalty: 0,
      max_tokens: 32_768,
      seed: 123_456_789,
      enable_thinking: false,
    };
    for (const params of [{}, all, { enable_thinking: true }, { seed: 0 }]) {
      expect(draftParams(paramsDraft(params))).toEqual(params);
    }
  });

  test("has no issue with empty or valid fields", () => {
    const empty = paramsDraft({});
    for (const { key } of PARAMS) expect(paramIssue(empty, key)).toBeNull();
    expect(
      paramIssue(paramsDraft({ temperature: 2 }), "temperature"),
    ).toBeNull();
  });

  test("names what is out of range or no number, at its field only", () => {
    const draft = paramsDraft({ top_p: 0.5 });
    for (const temperature of ["2.1", "-1", "warm"]) {
      const typed = { ...draft, numbers: { ...draft.numbers, temperature } };
      expect(paramIssue(typed, "temperature")).toBeTruthy();
      expect(paramIssue(typed, "top_p")).toBeNull();
    }
  });
});
