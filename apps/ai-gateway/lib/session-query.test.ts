import { expect, test } from "bun:test";
import { firstTurnNumber } from "./session-query";

test("the first turn is 1 when all are shown", () => {
  expect(firstTurnNumber(1, 1)).toBe(1);
  expect(firstTurnNumber(37, 37)).toBe(1);
  expect(firstTurnNumber(500, 500)).toBe(1);
});

test("the first turn follows the ones left out", () => {
  expect(firstTurnNumber(501, 500)).toBe(2);
  expect(firstTurnNumber(1200, 500)).toBe(701);
});

test("numbering from the first shown turn ends on the total", () => {
  for (const [total, shown] of [
    [10, 1],
    [10, 9],
    [10, 10],
  ]) {
    expect(firstTurnNumber(total, shown) + shown - 1).toBe(total);
  }
});
