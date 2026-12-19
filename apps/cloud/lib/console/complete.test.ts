import { describe, expect, test } from "bun:test";

import {
  completeWhole,
  tagVocabulary,
  WHOLE_COMPLETION_LIMIT,
} from "./complete";
import type { Completion } from "./reference-complete";

function values(...list: string[]): { value: string }[] {
  return list.map((value) => ({ value }));
}

function inserts(completion: Completion | null): string[] {
  return (completion?.items ?? []).map((item) => item.insert);
}

describe("completeWhole", () => {
  test("offers prefix matches first, then substring matches, each in input order", () => {
    const completion = completeWhole(
      "pr",
      values("api-prod", "prod", "staging", "Preview", "sprint", "primary"),
    );
    expect(inserts(completion)).toEqual([
      "prod",
      "Preview",
      "primary",
      "api-prod",
      "sprint",
    ]);
  });

  test("matching ignores case in both directions", () => {
    expect(
      inserts(completeWhole("PR", values("prod", "xPRo", "staging"))),
    ).toEqual(["prod", "xPRo"]);
  });

  test("replaces the whole text", () => {
    const completion = completeWhole("pro", values("prod"));
    expect(completion?.from).toBe(0);
    expect(completion?.to).toBe(3);
  });

  test("an empty text offers every candidate in order, over an empty range", () => {
    const completion = completeWhole("", values("b", "a", "c"));
    expect(inserts(completion)).toEqual(["b", "a", "c"]);
    expect(completion?.from).toBe(0);
    expect(completion?.to).toBe(0);
  });

  test("offers each value once", () => {
    expect(
      inserts(completeWhole("p", values("prod", "prod", "api-p", "api-p"))),
    ).toEqual(["prod", "api-p"]);
  });

  test("does not offer the value already typed in full", () => {
    expect(
      inserts(completeWhole("prod", values("prod", "production"))),
    ).toEqual(["production"]);
  });

  test("is null when only the typed value matches", () => {
    expect(completeWhole("prod", values("prod", "staging"))).toBeNull();
  });

  test("is null when nothing matches", () => {
    expect(completeWhole("zzz", values("prod", "staging"))).toBeNull();
    expect(completeWhole("prod", [])).toBeNull();
  });

  test("the default limit is 8", () => {
    expect(WHOLE_COMPLETION_LIMIT).toBe(8);
    const many = Array.from({ length: 12 }, (_, i) => `env-${i}`);
    expect(inserts(completeWhole("env", values(...many)))).toEqual(
      many.slice(0, 8),
    );
  });

  test("a custom limit caps the items", () => {
    expect(
      inserts(completeWhole("e", values("e1", "e2", "e3", "e4"), 2)),
    ).toEqual(["e1", "e2"]);
  });

  test("prefix matches are kept ahead of substring matches when capped", () => {
    expect(
      inserts(completeWhole("pr", values("a-pr", "b-pr", "c-pr", "prod"), 2)),
    ).toEqual(["prod", "a-pr"]);
  });
});

describe("tagVocabulary", () => {
  test("counts, per key, how many resources use each value", () => {
    const vocabulary = tagVocabulary([
      { env: "prod", team: "core" },
      { env: "prod" },
      { env: "staging", team: "core" },
      {},
      { owner: "deniz" },
    ]);
    expect(vocabulary).toEqual(
      new Map([
        [
          "env",
          new Map([
            ["prod", 2],
            ["staging", 1],
          ]),
        ],
        ["team", new Map([["core", 2]])],
        ["owner", new Map([["deniz", 1]])],
      ]),
    );
  });

  test("no tag sets give an empty vocabulary", () => {
    expect(tagVocabulary([]).size).toBe(0);
    expect(tagVocabulary([{}, {}]).size).toBe(0);
  });

  test("an empty value is still a value", () => {
    expect(tagVocabulary([{ flag: "" }, { flag: "" }]).get("flag")).toEqual(
      new Map([["", 2]]),
    );
  });
});
