import { describe, expect, test } from "bun:test";
import { dieBlocks, type PlacedBlock } from "./layout";
import {
  HOME_POSE,
  modelBlocks,
  PLAN_POSE,
  projectBlocks,
  projectOf,
  projectStop,
} from "./stops";

const STOCKWATCHER = "6b13c4eb225db381c6d4f2ea";
const UNKNOWN = "000000000000000000000000";

/** Every block a line longer, a little smaller and moved, so none equals its committed self. */
const otherDie: PlacedBlock[] = dieBlocks.map((block) => ({
  ...block,
  lines: block.lines + 1,
  x: block.x / 2,
  y: block.y / 2,
  w: block.w / 2,
  h: block.h / 2,
}));

function without(...gone: string[]) {
  return otherDie.filter(({ path }) => !gone.includes(path));
}

function fromOtherDie(blocks: readonly PlacedBlock[]) {
  return blocks.map(({ path }) => otherDie.find((one) => one.path === path));
}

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

describe("modelBlocks", () => {
  const paths = modelBlocks().map(({ path }) => path);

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

  test("defaults to the committed die", () => {
    expect(modelBlocks()).toEqual(modelBlocks(dieBlocks));
  });

  test("takes the same blocks from the die it is given", () => {
    const blocks = modelBlocks(otherDie);

    expect(blocks.map(({ path }) => path)).toEqual(paths);
    expect(blocks).toEqual(
      expect.arrayContaining(
        otherDie.filter(({ path }) => paths.includes(path)),
      ),
    );
  });

  test("leaves out a block its die lacks", () => {
    expect(modelBlocks(without("apps/mcp")).map(({ path }) => path)).toEqual(
      paths.filter((path) => path !== "apps/mcp"),
    );
  });

  test("is empty on an empty die", () => {
    expect(modelBlocks([])).toEqual([]);
  });
});

describe("a project on another die", () => {
  const ids = [
    ...new Set(dieBlocks.flatMap(({ path }) => projectOf(path) ?? [])),
  ];

  test("defaults to the committed die", () => {
    for (const id of ids) {
      expect(projectBlocks(id)).toEqual(projectBlocks(id, dieBlocks));
      expect(projectStop(id)).toEqual(projectStop(id, dieBlocks));
    }
  });

  test("has the same blocks, as that die places them", () => {
    expect(ids).toContain(STOCKWATCHER);
    for (const id of ids) {
      const blocks = projectBlocks(id, otherDie);

      expect(blocks.map(({ path }) => path)).toEqual(
        projectBlocks(id).map(({ path }) => path),
      );
      expect(fromOtherDie(blocks)).toEqual(blocks);
    }
  });

  test("lights the blocks of that die", () => {
    for (const id of ids) {
      const lit = projectStop(id, otherDie)?.lit ?? [];

      expect(lit.length).toBeGreaterThan(0);
      expect(fromOtherDie(lit)).toEqual([...lit]);
    }
  });

  test("aims a stop at where that die has its block", () => {
    const wholeChip = [HOME_POSE, PLAN_POSE];
    const aimed = ids.filter((id) => {
      const stop = projectStop(id);
      return stop && !wholeChip.includes(stop.pose);
    });

    expect(aimed).toContain(STOCKWATCHER);
    for (const id of aimed) {
      const committed = projectStop(id);
      const other = projectStop(id, otherDie);

      expect(other?.pose).not.toEqual(committed?.pose);
      expect(other?.portrait).not.toEqual(committed?.portrait);
    }
  });

  test("has no blocks and no stop where the die is empty", () => {
    expect(projectBlocks(STOCKWATCHER, [])).toEqual([]);
    expect(projectStop(STOCKWATCHER, [])).toBeNull();
  });
});
