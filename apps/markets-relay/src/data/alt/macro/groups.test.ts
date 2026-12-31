import { expect, test } from "bun:test";
import { type GroupBoard, mergeGroups } from "./groups";

const performance: GroupBoard = {
  columns: ["Perf Week", "Volume"],
  rows: [
    { name: "Energy", values: { "Perf Week": 1.2, Volume: 500 } },
    { name: "Utilities", values: { "Perf Week": -0.4, Volume: null } },
  ],
};
const valuation: GroupBoard = {
  columns: ["P/E", "Volume"],
  rows: [
    { name: "Utilities", values: { "P/E": 18.5, Volume: null } },
    { name: "Energy", values: { "P/E": 11, Volume: 500 } },
  ],
};
const size: GroupBoard = {
  columns: ["Stocks"],
  rows: [
    { name: "Energy", values: { Stocks: 240 } },
    { name: "Utilities", values: { Stocks: 100 } },
  ],
};

test("columns of every table are united, each once", () => {
  expect(
    [...mergeGroups([performance, valuation, size]).columns].sort(),
  ).toEqual(["P/E", "Perf Week", "Stocks", "Volume"]);
});

test("rows join on the group's name whatever their order", () => {
  const { rows } = mergeGroups([performance, valuation, size]);
  expect([...rows].sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    {
      name: "Energy",
      values: { "Perf Week": 1.2, Volume: 500, "P/E": 11, Stocks: 240 },
    },
    {
      name: "Utilities",
      values: { "Perf Week": -0.4, Volume: null, "P/E": 18.5, Stocks: 100 },
    },
  ]);
});

test("one table is unchanged by the merge", () => {
  expect(mergeGroups([performance])).toEqual(performance);
});

test("merging leaves the tables it was given alone", () => {
  const first = structuredClone(performance);
  const second = structuredClone(valuation);
  mergeGroups([first, second]);
  expect(first).toEqual(performance);
  expect(second).toEqual(valuation);
});
