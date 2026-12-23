import { expect, test } from "bun:test";
import { meanScore, scoreNames } from "./scorers";

test("score names of several runs are each listed once", () => {
  expect(
    scoreNames([
      { exact: 1, contains: 0 },
      { contains: 1, json_valid: 1 },
    ]),
  ).toEqual(["exact", "contains", "json_valid"]);
});

test("score names keep the order they were set in, judges after the rest", () => {
  expect(scoreNames([{ judge: 1, exact: 0, contains: 1 }])).toEqual([
    "exact",
    "contains",
    "judge",
  ]);
  expect(
    scoreNames([
      { judge: 1, regex: 0 },
      { regex: 1, exact: 1 },
    ]),
  ).toEqual(["regex", "exact", "judge"]);
});

test("the mean score is null without scores", () => {
  expect(meanScore({})).toBeNull();
  expect(meanScore({ exact: 0 })).toBe(0);
  expect(meanScore({ exact: 1, judge: 0.5 })).toBe(0.75);
});
