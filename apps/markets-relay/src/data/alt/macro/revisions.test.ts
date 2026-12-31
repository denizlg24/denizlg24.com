import { describe, expect, test } from "bun:test";
import { breadth } from "./revisions";

describe("revision breadth", () => {
  test("is null when nothing changed", () => {
    expect(breadth([])).toBeNull();
    expect(breadth([{ up: 0, down: 0 }])).toBeNull();
  });

  test("is raises less cuts over all changes, as a fraction", () => {
    expect(
      breadth([
        { up: 6, down: 1 },
        { up: 0, down: 1 },
      ]),
    ).toBeCloseTo(0.5, 6);
  });

  test("runs from all cuts to all raises", () => {
    expect(breadth([{ up: 0, down: 4 }])).toBeCloseTo(-1, 6);
    expect(breadth([{ up: 4, down: 0 }])).toBeCloseTo(1, 6);
  });

  test("raises matched by cuts are zero, not missing", () => {
    expect(
      breadth([
        { up: 3, down: 0 },
        { up: 0, down: 3 },
      ]),
    ).toBeCloseTo(0, 6);
  });

  test("companies without changes do not dilute it", () => {
    const changed = { up: 2, down: 1 };
    const alone = breadth([changed]);
    expect(alone).not.toBeNull();
    expect(breadth([changed, { up: 0, down: 0 }])).toBe(alone);
  });
});
