import { describe, expect, mock, test } from "bun:test";

mock.module("server-only", () => ({}));
const { decided } = await import("./judge");

describe("whether an answer is clear enough", () => {
  test("a winner well clear of the runner-up is the answer", () => {
    expect(
      decided(
        { choice: "macro", probabilities: { macro: 0.8, chart: 0.2 } },
        0.3,
      ),
    ).toBe("macro");
  });

  test("a narrow winner is no answer", () => {
    expect(
      decided(
        { choice: "macro", probabilities: { macro: 0.55, chart: 0.45 } },
        0.3,
      ),
    ).toBeNull();
  });

  test("a lead of exactly the margin is enough", () => {
    // Binary fractions, so the difference is exactly 0.5.
    expect(
      decided(
        { choice: "macro", probabilities: { macro: 0.75, chart: 0.25 } },
        0.5,
      ),
    ).toBe("macro");
  });

  test("the lead is over the runner-up, wherever the options are listed", () => {
    const close = { noise: 0.02, chart: 0.45, legal: 0.03, macro: 0.5 };
    expect(decided({ choice: "macro", probabilities: close }, 0.2)).toBeNull();
    const clear = { noise: 0.15, macro: 0.5, chart: 0.2, legal: 0.15 };
    expect(decided({ choice: "macro", probabilities: clear }, 0.2)).toBe(
      "macro",
    );
  });

  test("an answer without odds is undecided", () => {
    expect(decided({ choice: "macro" }, 0.1)).toBeNull();
    expect(decided({ choice: "macro", probabilities: {} }, 0.1)).toBeNull();
  });

  test("the only option is the answer", () => {
    expect(
      decided({ choice: "macro", probabilities: { macro: 0.9 } }, 0.2),
    ).toBe("macro");
  });
});
