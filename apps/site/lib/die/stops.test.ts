import { describe, expect, test } from "bun:test";
import { dieBlocks } from "./layout";
import { MODEL_BLOCKS, projectBlocks, projectOf, projectStop } from "./stops";

const STOCKWATCHER = "6b13c4eb225db381c6d4f2ea";
const UNKNOWN = "000000000000000000000000";

describe("a project on the die", () => {
  test("has its main block first", () => {
    expect(projectBlocks(STOCKWATCHER)[0]?.path).toBe("apps/stockwatcher");
  });

  test("lights its main block", () => {
    const lit = projectStop(STOCKWATCHER)?.lit.map(({ path }) => path);

    expect(lit).toContain("apps/stockwatcher");
  });

  test("is found from its main block", () => {
    expect(projectOf("apps/stockwatcher")).toBe(STOCKWATCHER);
  });

  test("owns only blocks that lead back to a project with that block", () => {
    for (const { path } of dieBlocks) {
      const id = projectOf(path);
      if (id === undefined) continue;
      expect(projectBlocks(id).map((b) => b.path)).toContain(path);
      expect(projectStop(id)).not.toBeNull();
    }
  });
});

describe("a project not on the die", () => {
  test.each([UNKNOWN, ""])("has no blocks and no stop: %p", (id) => {
    expect(projectBlocks(id)).toEqual([]);
    expect(projectStop(id)).toBeNull();
  });

  test.each(["apps/nothing", "", "apps/site"])(
    "owns no block at %p",
    (path) => {
      expect(projectOf(path)).toBeUndefined();
    },
  );
});

describe("MODEL_BLOCKS", () => {
  const paths = MODEL_BLOCKS.map(({ path }) => path);

  test("includes the gateway and the MCP server", () => {
    expect(paths).toContain("apps/llm-gateway");
    expect(paths).toContain("apps/mcp");
  });

  test("lists each block once, all on the die", () => {
    expect(new Set(paths).size).toBe(paths.length);
    expect(dieBlocks.map(({ path }) => path)).toEqual(
      expect.arrayContaining(paths),
    );
  });
});
