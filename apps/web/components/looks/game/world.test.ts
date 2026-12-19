import { describe, expect, test } from "bun:test";
import {
  buildWorld,
  collides,
  feetBox,
  type Interactable,
  MAP_H,
  MAP_W,
  MAX_PRESENTS,
  nearestInteractable,
  T,
  TILE,
  tileAt,
  type World,
} from "./world";

const ids = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefix}-${i + 1}`);

const STANDARD = {
  projectIds: ids("proj", 12),
  timelineIds: ids("tl", 13),
};

function presentIds(world: World): string[] {
  const out: string[] = [];
  for (const item of world.interactables) {
    if (item.target.kind === "present") out.push(item.target.projectId);
  }
  return out;
}

function signpostIds(world: World): string[] {
  const out: string[] = [];
  for (const item of world.interactables) {
    if (item.target.kind === "signpost") out.push(item.target.timelineId);
  }
  return out;
}

function walkable(world: World, x: number, y: number): boolean {
  return !collides(world, feetBox(x, y));
}

/** Flood fill on a 2px grid anchored at spawn, 4-connected. */
function reachablePositions(world: World): Array<[number, number]> {
  const step = 2;
  const { x: sx, y: sy } = world.spawn;
  const maxX = MAP_W * TILE;
  const maxY = MAP_H * TILE;
  const seen = new Set<string>();
  const out: Array<[number, number]> = [];
  const queue: Array<[number, number]> = [[sx, sy]];
  seen.add(`${sx},${sy}`);
  while (queue.length > 0) {
    const next = queue.pop();
    if (next === undefined) break;
    const [x, y] = next;
    out.push([x, y]);
    const neighbours: Array<[number, number]> = [
      [x + step, y],
      [x - step, y],
      [x, y + step],
      [x, y - step],
    ];
    for (const [nx, ny] of neighbours) {
      if (nx < -TILE || ny < -TILE || nx > maxX + TILE || ny > maxY + TILE) {
        continue;
      }
      const key = `${nx},${ny}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (walkable(world, nx, ny)) queue.push([nx, ny]);
    }
  }
  return out;
}

function unreachableInteractables(world: World): string[] {
  const reachable = reachablePositions(world);
  const missing: string[] = [];
  for (const item of world.interactables) {
    const ok = reachable.some(
      ([x, y]) => Math.hypot(x - item.x, y - 4 - item.y) <= item.radius,
    );
    if (!ok) missing.push(item.id);
  }
  return missing;
}

describe("buildWorld", () => {
  test("is deterministic for the same input", () => {
    const a = buildWorld(STANDARD);
    const b = buildWorld({
      projectIds: [...STANDARD.projectIds],
      timelineIds: [...STANDARD.timelineIds],
    });
    expect(Array.from(a.tiles)).toEqual(Array.from(b.tiles));
    expect(a.props.map((p) => ({ id: p.id, x: p.x, y: p.y }))).toEqual(
      b.props.map((p) => ({ id: p.id, x: p.x, y: p.y })),
    );
    expect(a.interactables).toEqual(b.interactables);
    expect(a.spawn).toEqual(b.spawn);
  });

  test("has one tile per map cell", () => {
    const world = buildWorld(STANDARD);
    expect(world.tiles.length).toBe(MAP_W * MAP_H);
  });

  test("exposes the spec constants", () => {
    expect(TILE).toBe(16);
    expect(MAP_W).toBe(64);
    expect(MAP_H).toBe(46);
    expect(MAX_PRESENTS).toBe(24);
  });

  test("has one interactable per building", () => {
    const world = buildWorld(STANDARD);
    const itemIds = world.interactables.map((i) => i.id);
    for (const b of [
      "cabin",
      "workshop",
      "library",
      "post-office",
      "clock-tower",
    ]) {
      expect(itemIds).toContain(`building:${b}`);
    }
    const buildingTargets = world.interactables.filter(
      (i) => i.target.kind === "building",
    );
    expect(buildingTargets.length).toBe(5);
  });

  test("has one present per project, with matching id and target", () => {
    const world = buildWorld(STANDARD);
    expect(presentIds(world)).toHaveLength(12);
    expect([...presentIds(world)].sort()).toEqual(
      [...STANDARD.projectIds].sort(),
    );
    for (const projectId of STANDARD.projectIds) {
      const item = world.interactables.find(
        (i) => i.id === `present:${projectId}`,
      );
      expect(item?.target).toEqual({ kind: "present", projectId });
    }
  });

  test("has one signpost per timeline id, with matching id and target", () => {
    const world = buildWorld(STANDARD);
    expect([...signpostIds(world)].sort()).toEqual(
      [...STANDARD.timelineIds].sort(),
    );
    for (const timelineId of STANDARD.timelineIds) {
      const item = world.interactables.find(
        (i) => i.id === `sign:${timelineId}`,
      );
      expect(item?.target).toEqual({ kind: "signpost", timelineId });
    }
  });

  test("caps presents at MAX_PRESENTS, dropping projects beyond it", () => {
    const projectIds = ids("p", 30);
    const world = buildWorld({ projectIds, timelineIds: ["t"] });
    const found = presentIds(world);
    expect(found).toHaveLength(MAX_PRESENTS);
    expect([...found].sort()).toEqual(projectIds.slice(0, MAX_PRESENTS).sort());
    for (const dropped of projectIds.slice(MAX_PRESENTS)) {
      expect(world.interactables.map((i) => i.id)).not.toContain(
        `present:${dropped}`,
      );
    }
  });

  test("exactly MAX_PRESENTS projects all get a present", () => {
    const projectIds = ids("p", MAX_PRESENTS);
    const world = buildWorld({ projectIds, timelineIds: [] });
    expect([...presentIds(world)].sort()).toEqual([...projectIds].sort());
  });

  function fixedTargetSummary(world: World) {
    const kinds = new Map<string, number>();
    const bump = (k: string) => kinds.set(k, (kinds.get(k) ?? 0) + 1);
    for (const { target } of world.interactables) {
      switch (target.kind) {
        case "npc":
          bump(`npc:${target.npc}`);
          break;
        case "place":
          bump(`place:${target.place}`);
          break;
        case "big-tree":
        case "mailbox":
        case "snowman":
          bump(target.kind);
          break;
        default:
          break;
      }
    }
    return kinds;
  }

  for (const [name, input] of [
    ["standard input", STANDARD],
    ["empty input", { projectIds: [], timelineIds: [] }],
  ] as const) {
    test(`has the fixed interactables for ${name}`, () => {
      const kinds = fixedTargetSummary(buildWorld(input));
      expect(kinds.get("big-tree")).toBe(1);
      expect(kinds.get("place:notice-board")).toBe(1);
      expect(kinds.get("place:terminal")).toBe(1);
      expect(kinds.get("mailbox")).toBe(1);
      expect(kinds.get("npc:fox")).toBe(1);
      expect(kinds.get("npc:guide")).toBe(1);
      expect(kinds.get("npc:elf")).toBe(1);
      expect(kinds.get("npc:reindeer")).toBe(1);
      expect(kinds.get("snowman")).toBe(3);
    });
  }

  test("empty inputs produce no presents or signposts but keep buildings", () => {
    const world = buildWorld({ projectIds: [], timelineIds: [] });
    expect(presentIds(world)).toEqual([]);
    expect(signpostIds(world)).toEqual([]);
    expect(
      world.interactables.filter((i) => i.target.kind === "building"),
    ).toHaveLength(5);
  });

  for (const [name, input] of [
    ["12 projects / 13 timeline ids", STANDARD],
    [
      "30 projects / 1 timeline id",
      { projectIds: ids("p", 30), timelineIds: ["only"] },
    ],
    ["empty input", { projectIds: [], timelineIds: [] }],
  ] as const) {
    test(`interactable ids are unique (${name})`, () => {
      const world = buildWorld(input);
      const all = world.interactables.map((i) => i.id);
      expect(new Set(all).size).toBe(all.length);
    });

    test(`spawn is not inside a collision (${name})`, () => {
      const world = buildWorld(input);
      expect(collides(world, feetBox(world.spawn.x, world.spawn.y))).toBe(
        false,
      );
    });
  }
});

describe("tileAt", () => {
  const world = buildWorld(STANDARD);

  test("returns forest outside the map", () => {
    expect(tileAt(world, -1, 0)).toBe(T.forest);
    expect(tileAt(world, 0, -1)).toBe(T.forest);
    expect(tileAt(world, MAP_W, 0)).toBe(T.forest);
    expect(tileAt(world, 0, MAP_H)).toBe(T.forest);
    expect(tileAt(world, -100, -100)).toBe(T.forest);
    expect(tileAt(world, MAP_W + 5, MAP_H + 5)).toBe(T.forest);
  });

  test("returns a known tile kind inside the map", () => {
    const kinds = new Set<number>(Object.values(T));
    for (let ty = 0; ty < MAP_H; ty += 1) {
      for (let tx = 0; tx < MAP_W; tx += 1) {
        if (!kinds.has(tileAt(world, tx, ty))) {
          throw new Error(`unknown tile at ${tx},${ty}`);
        }
      }
    }
  });
});

describe("collides and feetBox", () => {
  const world = buildWorld(STANDARD);

  test("feetBox is a small box around the feet", () => {
    const box = feetBox(200, 300);
    expect(box.w).toBeGreaterThan(0);
    expect(box.h).toBeGreaterThan(0);
    expect(box.w).toBeLessThanOrEqual(12);
    expect(box.h).toBeLessThanOrEqual(8);
    expect(box.x).toBeLessThanOrEqual(200);
    expect(box.x + box.w).toBeGreaterThanOrEqual(200);
    expect(Math.abs(box.y + box.h / 2 - 300)).toBeLessThanOrEqual(4);
  });

  test("feetBox translates with its anchor", () => {
    const a = feetBox(100, 120);
    const b = feetBox(137, 81);
    expect(b).toEqual({ x: a.x + 37, y: a.y - 39, w: a.w, h: a.h });
  });

  test("boxes outside the map collide", () => {
    expect(collides(world, feetBox(-20, -20))).toBe(true);
    expect(collides(world, { x: -10, y: 100, w: 4, h: 4 })).toBe(true);
    expect(collides(world, { x: 100, y: -10, w: 4, h: 4 })).toBe(true);
    expect(collides(world, { x: MAP_W * TILE + 2, y: 100, w: 4, h: 4 })).toBe(
      true,
    );
    expect(collides(world, { x: 100, y: MAP_H * TILE + 2, w: 4, h: 4 })).toBe(
      true,
    );
  });

  test("a box on a forest tile collides", () => {
    let checked = 0;
    for (let ty = 0; ty < MAP_H; ty += 1) {
      for (let tx = 0; tx < MAP_W; tx += 1) {
        if (tileAt(world, tx, ty) !== T.forest) continue;
        checked += 1;
        const box = { x: tx * TILE + 6, y: ty * TILE + 6, w: 4, h: 4 };
        if (!collides(world, box)) {
          throw new Error(`forest tile ${tx},${ty} does not collide`);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("a box inside any collider collides", () => {
    expect(world.colliders.length).toBeGreaterThan(0);
    for (const c of world.colliders) {
      const box = {
        x: c.x + c.w / 2 - 0.5,
        y: c.y + c.h / 2 - 0.5,
        w: 1,
        h: 1,
      };
      expect(collides(world, box)).toBe(true);
    }
  });

  test("a box inside any prop collider collides", () => {
    for (const p of world.props) {
      if (!p.collider) continue;
      const c = p.collider;
      const box = {
        x: c.x + c.w / 2 - 0.5,
        y: c.y + c.h / 2 - 0.5,
        w: 1,
        h: 1,
      };
      expect({ id: p.id, hit: collides(world, box) }).toEqual({
        id: p.id,
        hit: true,
      });
    }
  });

  test("a box on a building footprint collides", () => {
    expect(world.buildings).toHaveLength(5);
    for (const b of world.buildings) {
      const box = {
        x: (b.tx + b.tw / 2) * TILE - 2,
        y: (b.ty + b.th / 2) * TILE - 2,
        w: 4,
        h: 4,
      };
      expect({ kind: b.kind, hit: collides(world, box) }).toEqual({
        kind: b.kind,
        hit: true,
      });
    }
  });
});

describe("reachability", () => {
  test("every interactable is reachable from spawn (12 projects, 13 timeline ids)", () => {
    expect(unreachableInteractables(buildWorld(STANDARD))).toEqual([]);
  }, 60_000);

  test("every interactable is reachable from spawn (30 projects, 1 timeline id)", () => {
    const world = buildWorld({
      projectIds: ids("p", 30),
      timelineIds: ["only"],
    });
    expect(unreachableInteractables(world)).toEqual([]);
  }, 60_000);
});

describe("nearestInteractable", () => {
  const world = buildWorld(STANDARD);

  // Probe 2px below the item: the distance is 2 whether measured from (x, y)
  // or from the player's (x, y - 4), so the test holds for either convention.
  test("finds an isolated interactable from right beside it", () => {
    let checked = 0;
    for (const item of world.interactables) {
      const isolated = world.interactables.every(
        (other) =>
          other === item || Math.hypot(other.x - item.x, other.y - item.y) > 12,
      );
      if (!isolated || item.radius < 2) continue;
      checked += 1;
      expect(nearestInteractable(world, item.x, item.y + 2)?.id).toBe(item.id);
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("returns null far from everything", () => {
    expect(nearestInteractable(world, -5000, -5000)).toBeNull();
  });

  test("skip excludes the matching items", () => {
    const item = world.interactables.find((i) => i.target.kind === "mailbox");
    expect(item).toBeDefined();
    if (!item) return;
    const result = nearestInteractable(
      world,
      item.x,
      item.y + 2,
      (i) => i.id === item.id,
    );
    expect(result?.id).not.toBe(item.id);
  });

  test("skipping everything returns null", () => {
    for (const item of world.interactables.slice(0, 10)) {
      expect(nearestInteractable(world, item.x, item.y + 2, () => true)).toBe(
        null,
      );
    }
  });

  function synthetic(items: Interactable[]): World {
    return { ...world, interactables: items };
  }
  const item = (id: string, x: number, y: number, radius: number) => ({
    id,
    x,
    y,
    radius,
    label: id,
    target: { kind: "mailbox" as const },
  });

  test("picks the closer of two in range", () => {
    const w = synthetic([item("a", 100, 100, 20), item("b", 110, 100, 20)]);
    expect(nearestInteractable(w, 104, 102)?.id).toBe("a");
    expect(nearestInteractable(w, 106, 102)?.id).toBe("b");
  });

  test("an item just inside its radius is found, just outside is not", () => {
    const w = synthetic([item("a", 100, 100, 10)]);
    // distance sqrt(9.7^2 + 2^2) ~= 9.90, sqrt(9.9^2 + 2^2) ~= 10.10
    expect(nearestInteractable(w, 109.7, 102)?.id).toBe("a");
    expect(nearestInteractable(w, 109.9, 102)).toBeNull();
  });

  test("a closer item out of its own range loses to a farther one in range", () => {
    const w = synthetic([item("near", 100, 100, 3), item("far", 108, 100, 20)]);
    // near at ~4.03 (radius 3, out of range), far at ~4.92 (radius 20)
    expect(nearestInteractable(w, 103.5, 102)?.id).toBe("far");
  });

  test("skip falls through to the next nearest", () => {
    const w = synthetic([item("a", 100, 100, 20), item("b", 110, 100, 20)]);
    expect(nearestInteractable(w, 104, 102, (i) => i.id === "a")?.id).toBe("b");
  });
});
