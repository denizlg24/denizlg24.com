import { describe, expect, test } from "bun:test";
import type { RunStatus } from "./labels";
import { promptRemoval } from "./prompt-removal";

const LIVE: RunStatus[] = ["queued", "running"];
const ENDED: RunStatus[] = ["completed", "failed", "cancelled"];

describe("removing a prompt", () => {
  test("deletes one no run uses", () => {
    expect(promptRemoval([])).toBe("delete");
  });

  test.each(LIVE)("refuses while a run is %s", (status) => {
    expect(promptRemoval([status])).toBe("refuse");
  });

  test.each(ENDED)("archives when its only run is %s", (status) => {
    expect(promptRemoval([status])).toBe("archive");
  });

  test("refuses for one live run among ended ones, in any position", () => {
    for (const live of LIVE) {
      expect(promptRemoval([live, ...ENDED])).toBe("refuse");
      expect(promptRemoval([...ENDED, live])).toBe("refuse");
      expect(promptRemoval(["completed", live, "failed"])).toBe("refuse");
    }
  });

  test("archives for any mix of ended runs", () => {
    expect(promptRemoval(ENDED)).toBe("archive");
    expect(promptRemoval([...ENDED].reverse())).toBe("archive");
  });
});
