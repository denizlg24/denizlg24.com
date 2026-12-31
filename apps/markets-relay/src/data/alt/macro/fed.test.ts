import { describe, expect, test } from "bun:test";
import { contractFor, impliedPath, type Outcome, outcomes } from "./fed";

const daysIn = (month: string) => {
  const [year = 0, number = 0] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
};

type Decision = { date: string; rate: number };

const monthAverage = (start: number, decisions: Decision[], month: string) => {
  const days = daysIn(month);
  let sum = 0;
  for (let day = 1; day <= days; day++) {
    const today = `${month}-${String(day).padStart(2, "0")}`;
    sum += decisions.filter(({ date }) => date < today).at(-1)?.rate ?? start;
  }
  return sum / days;
};

const chance = (spread: Outcome[] | undefined, steps: number) =>
  (spread ?? [])
    .filter((outcome) => outcome.steps === steps)
    .reduce((sum, { probability }) => sum + probability, 0);

const total = (spread: Outcome[]) =>
  spread.reduce((sum, { probability }) => sum + probability, 0);

describe("contract codes", () => {
  test.each([
    ["2027-01", "ZQF27"],
    ["2027-02", "ZQG27"],
    ["2027-03", "ZQH27"],
    ["2027-04", "ZQJ27"],
    ["2027-05", "ZQK27"],
    ["2027-06", "ZQM27"],
    ["2027-07", "ZQN27"],
    ["2027-08", "ZQQ27"],
    ["2027-09", "ZQU27"],
    ["2027-10", "ZQV27"],
    ["2027-11", "ZQX27"],
    ["2026-12", "ZQZ26"],
  ])("%s trades as %s", (month, code) => {
    expect(contractFor(month)).toContain(code);
  });
});

describe("the implied path", () => {
  test("no meetings, no steps", () => {
    expect(impliedPath(4, new Map([["2027-01", 4]]), [])).toEqual([]);
  });

  test("a clean following month is the rate after the meeting", () => {
    const path = impliedPath(4, new Map([["2027-02", 4.2]]), ["2027-01-27"]);
    expect(path).toHaveLength(1);
    expect(path[0]?.date).toBe("2027-01-27");
    expect(path[0]?.before).toBeCloseTo(4, 6);
    expect(path[0]?.after).toBeCloseTo(4.2, 6);
  });

  test("the month after December is January", () => {
    const path = impliedPath(4, new Map([["2027-01", 3.9]]), ["2026-12-16"]);
    expect(path[0]?.after).toBeCloseTo(3.9, 6);
  });

  test("with a meeting next month the decision month is split after the decision day", () => {
    const march = (17 * 4 + 14 * 4.31) / 31;
    const path = impliedPath(
      4,
      new Map([
        ["2027-03", march],
        ["2027-05", 4.5],
      ]),
      ["2027-03-17", "2027-04-28"],
    );
    expect(path.map(({ date }) => date)).toEqual(["2027-03-17", "2027-04-28"]);
    expect(path[0]?.after).toBeCloseTo(4.31, 6);
    expect(path[1]?.before).toBeCloseTo(4.31, 6);
    expect(path[1]?.after).toBeCloseTo(4.5, 6);
  });

  test("recovers a year of decisions from the monthly averages they produce", () => {
    const decisions: Decision[] = [
      { date: "2027-01-27", rate: 3.9 },
      { date: "2027-03-17", rate: 3.65 },
      { date: "2027-04-28", rate: 3.7 },
      { date: "2027-06-16", rate: 3.7 },
      { date: "2027-07-28", rate: 3.45 },
      { date: "2027-09-22", rate: 3.2 },
      { date: "2027-10-27", rate: 3.3 },
      { date: "2027-12-08", rate: 3.05 },
    ];
    const months = Array.from(
      { length: 13 },
      (_, index) =>
        `${2027 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`,
    );
    const path = impliedPath(
      4,
      new Map(
        months.map((month) => [month, monthAverage(4, decisions, month)]),
      ),
      decisions.map(({ date }) => date),
    );
    expect(path.map(({ date }) => date)).toEqual(
      decisions.map(({ date }) => date),
    );
    let before = 4;
    for (const [index, { rate }] of decisions.entries()) {
      expect(path[index]?.before).toBeCloseTo(before, 6);
      expect(path[index]?.after).toBeCloseTo(rate, 6);
      before = rate;
    }
  });

  test("an unpriced meeting is left out and a later one still appears", () => {
    const path = impliedPath(4, new Map([["2027-04", 4.3]]), [
      "2027-01-27",
      "2027-03-17",
    ]);
    expect(path.map(({ date }) => date)).toEqual(["2027-03-17"]);
    expect(path[0]?.after).toBeCloseTo(4.3, 6);
  });

  test("a decision on a month's last day never yields a broken rate", () => {
    const path = impliedPath(
      4,
      new Map([
        ["2027-03", 4],
        ["2027-04", 4.2],
        ["2027-05", 4.25],
      ]),
      ["2027-03-31", "2027-04-28"],
    );
    for (const { before, after } of path) {
      expect(Number.isFinite(before)).toBe(true);
      expect(Number.isFinite(after)).toBe(true);
    }
  });
});

describe("chances after each meeting", () => {
  const meeting = (before: number, after: number, date = "2027-01-27") => ({
    date,
    before,
    after,
  });

  test("no meetings, no chances", () => {
    expect(outcomes([])).toEqual([]);
  });

  test("a full quarter point is certain", () => {
    const [spread] = outcomes([meeting(4, 4.25)]);
    expect(chance(spread, 1)).toBeCloseTo(1, 6);
    expect(chance(spread, 0)).toBeCloseTo(0, 6);
  });

  test("no move is a certain hold", () => {
    expect(chance(outcomes([meeting(4, 4)])[0], 0)).toBeCloseTo(1, 6);
  });

  test("part of a quarter point is a bet between moving and holding", () => {
    const [hike] = outcomes([meeting(4, 4.1)]);
    expect(chance(hike, 1)).toBeCloseTo(0.4, 6);
    expect(chance(hike, 0)).toBeCloseTo(0.6, 6);
    const [cut] = outcomes([meeting(4, 3.9)]);
    expect(chance(cut, -1)).toBeCloseTo(0.4, 6);
    expect(chance(cut, 0)).toBeCloseTo(0.6, 6);
  });

  test("more than a quarter point is a bet between one step and two", () => {
    const [spread] = outcomes([meeting(4, 4.3)]);
    expect(chance(spread, 1)).toBeCloseTo(0.8, 6);
    expect(chance(spread, 2)).toBeCloseTo(0.2, 6);
    expect(chance(spread, 0)).toBeCloseTo(0, 6);
  });

  test("two even bets compound", () => {
    const [first, second] = outcomes([
      meeting(4, 4.125),
      meeting(4.125, 4.25, "2027-03-17"),
    ]);
    expect(chance(first, 0)).toBeCloseTo(0.5, 6);
    expect(chance(first, 1)).toBeCloseTo(0.5, 6);
    expect(chance(second, 0)).toBeCloseTo(0.25, 6);
    expect(chance(second, 1)).toBeCloseTo(0.5, 6);
    expect(chance(second, 2)).toBeCloseTo(0.25, 6);
  });

  test("a hike and a cut can land back where they started", () => {
    const spreads = outcomes([
      meeting(4, 4.25),
      meeting(4.25, 4, "2027-03-17"),
    ]);
    expect(chance(spreads[1], 0)).toBeCloseTo(1, 6);
  });

  test("every meeting's chances add up to one and average to the priced rate", () => {
    const rates = [4, 3.93, 3.6, 3.72, 3.72, 3.2, 3.31];
    const path = rates
      .slice(1)
      .map((after, index) =>
        meeting(rates[index] ?? Number.NaN, after, `2027-0${index + 1}-20`),
      );
    const spreads = outcomes(path);
    expect(spreads).toHaveLength(path.length);
    for (const [index, spread] of spreads.entries()) {
      expect(total(spread)).toBeCloseTo(1, 6);
      const mean = spread.reduce(
        (sum, { steps, probability }) => sum + steps * probability,
        0,
      );
      expect(4 + mean * 0.25).toBeCloseTo(path[index]?.after ?? Number.NaN, 6);
    }
  });
});
