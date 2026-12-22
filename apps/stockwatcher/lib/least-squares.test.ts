import { describe, expect, test } from "bun:test";
import { leastSquares } from "./analytics";

describe("least squares of y on x", () => {
  test("an exact line gives its own slope and intercept", () => {
    // y = 2x + 3
    const fit = leastSquares([1, 2, 3, 4, 5], [5, 7, 9, 11, 13]);
    expect(fit?.beta).toBeCloseTo(2, 10);
    expect(fit?.alpha).toBeCloseTo(3, 10);
    expect(fit?.r2).toBeCloseTo(1, 10);
    expect(fit?.correlation).toBeCloseTo(1, 10);
    expect(fit?.observations).toBe(5);
  });

  test("an exact falling line has correlation -1 and R² 1", () => {
    // y = -0.5x + 1
    const fit = leastSquares([0, 2, 4, 6], [1, 0, -1, -2]);
    expect(fit?.beta).toBeCloseTo(-0.5, 10);
    expect(fit?.alpha).toBeCloseTo(1, 10);
    expect(fit?.r2).toBeCloseTo(1, 10);
    expect(fit?.correlation).toBeCloseTo(-1, 10);
  });

  test("matches a noisy example worked by hand", () => {
    // means 3 and 4; Sxx = 10, Sxy = 6, Syy = 6
    // slope 6/10, intercept 4 - 0.6 × 3, R² = 36/60, r = √0.6
    const fit = leastSquares([1, 2, 3, 4, 5], [2, 4, 5, 4, 5]);
    expect(fit?.beta).toBeCloseTo(0.6, 10);
    expect(fit?.alpha).toBeCloseTo(2.2, 10);
    expect(fit?.r2).toBeCloseTo(0.6, 10);
    expect(fit?.correlation).toBeCloseTo(Math.sqrt(0.6), 10);
  });

  test("regresses y on x, not x on y", () => {
    // The same example with the sides swapped: 6/6 = 1, intercept 3 - 4
    const fit = leastSquares([2, 4, 5, 4, 5], [1, 2, 3, 4, 5]);
    expect(fit?.beta).toBeCloseTo(1, 10);
    expect(fit?.alpha).toBeCloseTo(-1, 10);
    expect(fit?.r2).toBeCloseTo(0.6, 10);
  });

  test("the order of the pairs does not matter", () => {
    const fit = leastSquares([4, 1, 5, 3, 2], [4, 2, 5, 5, 4]);
    expect(fit?.beta).toBeCloseTo(0.6, 10);
    expect(fit?.alpha).toBeCloseTo(2.2, 10);
  });

  test("a constant x has no estimate", () => {
    expect(leastSquares([3, 3, 3, 3], [1, 2, 3, 4])).toBeNull();
  });

  test("a constant x that binary floats cannot sum exactly has no estimate", () => {
    for (const value of [0.1, 0.001, 0.0123, -0.007]) {
      for (const length of [7, 13, 50]) {
        const xs = Array.from({ length }, () => value);
        const ys = Array.from({ length }, (_, i) => Math.sin(i));
        expect(leastSquares(xs, ys)).toBeNull();
      }
    }
  });

  test("a constant y has no estimate", () => {
    expect(leastSquares([1, 2, 3, 4], [3, 3, 3, 3])).toBeNull();
  });

  test("no observations, or a single one, have no estimate", () => {
    expect(leastSquares([], [])).toBeNull();
    expect(leastSquares([1], [2])).toBeNull();
  });
});
