import type { PlaceId } from "./progress";

export const TILE = 16;
export const MAP_W = 64;
export const MAP_H = 46;

export const T = {
  snow: 0,
  path: 1,
  plaza: 2,
  ice: 3,
  forest: 4,
} as const;

export type TileKind = (typeof T)[keyof typeof T];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type BuildingKind =
  | "cabin"
  | "workshop"
  | "library"
  | "post-office"
  | "clock-tower";

export interface Building {
  kind: BuildingKind;
  place: PlaceId;
  /** Footprint in tiles; the sprite rises above it. */
  tx: number;
  ty: number;
  tw: number;
  th: number;
  door: { tx: number; ty: number };
}

export type PropKind =
  | "tree"
  | "pine-small"
  | "lamp"
  | "snowman"
  | "present"
  | "signpost"
  | "campfire"
  | "fox"
  | "big-tree"
  | "notice-board"
  | "terminal"
  | "mailbox"
  | "reindeer"
  | "elf"
  | "guide"
  | "rock"
  | "bush"
  | "fence";

export interface Prop {
  id: string;
  kind: PropKind;
  /** Anchor at the prop's feet, in world pixels. */
  x: number;
  y: number;
  variant: number;
  collider?: Rect;
}

export type InteractionTarget =
  | { kind: "building"; building: BuildingKind; place: PlaceId }
  | { kind: "present"; projectId: string }
  | { kind: "signpost"; timelineId: string }
  | { kind: "npc"; npc: "fox" | "reindeer" | "elf" | "guide" }
  | { kind: "place"; place: "notice-board" | "terminal" }
  | { kind: "mailbox" }
  | { kind: "big-tree" }
  | { kind: "snowman"; propId: string };

export interface Interactable {
  id: string;
  x: number;
  y: number;
  radius: number;
  label: string;
  target: InteractionTarget;
}

export interface Light {
  x: number;
  y: number;
  radius: number;
  warm: boolean;
  flicker: boolean;
}

export interface World {
  tiles: Uint8Array;
  buildings: Building[];
  props: Prop[];
  interactables: Interactable[];
  lights: Light[];
  colliders: Rect[];
  spawn: { x: number; y: number };
}

export interface WorldInput {
  projectIds: readonly string[];
  timelineIds: readonly string[];
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const BUILDINGS: Building[] = [
  {
    kind: "cabin",
    place: "cabin",
    tx: 28,
    ty: 31,
    tw: 8,
    th: 4,
    door: { tx: 31, ty: 35 },
  },
  {
    kind: "workshop",
    place: "workshop",
    tx: 8,
    ty: 17,
    tw: 9,
    th: 5,
    door: { tx: 12, ty: 22 },
  },
  {
    kind: "library",
    place: "library",
    tx: 47,
    ty: 17,
    tw: 9,
    th: 5,
    door: { tx: 51, ty: 22 },
  },
  {
    kind: "post-office",
    place: "post-office",
    tx: 44,
    ty: 6,
    tw: 7,
    th: 4,
    door: { tx: 47, ty: 10 },
  },
  {
    kind: "clock-tower",
    place: "clock-tower",
    tx: 30,
    ty: 5,
    tw: 5,
    th: 5,
    door: { tx: 32, ty: 10 },
  },
];

const BUILDING_LABELS: Record<BuildingKind, string> = {
  cabin: "Knock on the cabin",
  workshop: "Enter the workshop",
  library: "Enter the library",
  "post-office": "Enter the post office",
  "clock-tower": "Read the clock tower",
};

export const PLAZA = { tx: 32, ty: 22, r: 5.5 };
export const LAKE = { tx: 14, ty: 8.5, rx: 9.5, ry: 4.8 };

/** The Trail of Years, as tile waypoints walked in order. */
export const TRAIL: ReadonlyArray<readonly [number, number]> = [
  [35, 40],
  [56, 40],
  [56, 26],
];

const PATHS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [
    [32, 27],
    [32, 29],
    [25, 29],
    [25, 36],
    [32, 36],
  ],
  [
    [12, 23],
    [27, 23],
  ],
  [
    [37, 23],
    [52, 23],
  ],
  [
    [32, 11],
    [32, 17],
  ],
  [
    [32, 13],
    [47, 13],
    [47, 11],
  ],
  [
    [32, 37],
    [32, 40],
  ],
  [
    [21, 36],
    [32, 36],
  ],
  [
    [12, 13],
    [12, 17],
  ],
  [
    [8, 24],
    [12, 24],
  ],
  ...[TRAIL],
];

/** Candidate spots for presents, in tiles; chosen in a seeded order. */
const PRESENT_SPOTS: ReadonlyArray<readonly [number, number]> = [
  [6, 27],
  [17, 29],
  [24, 18],
  [41, 16],
  [55, 12],
  [59, 18],
  [44, 30],
  [48, 35],
  [25, 41],
  [14, 39],
  [7, 34],
  [39, 7],
  [22, 7],
  [26, 11],
  [52, 27],
  [38, 34],
  [18, 25],
  [42, 36],
  [9, 14],
  [57, 7],
  [27, 28],
  [36, 28],
  [5, 20],
  [20, 41],
];

export const MAX_PRESENTS = PRESENT_SPOTS.length;

const SNOWMEN: ReadonlyArray<readonly [number, number]> = [
  [41, 30],
  [24, 14],
  [19, 28],
];

const LAMPS: ReadonlyArray<readonly [number, number]> = [
  [30, 27],
  [34, 27],
  [27, 21],
  [37, 21],
  [20, 22],
  [44, 22],
  [33, 12],
  [42, 12],
  [30, 38],
  [40, 37],
  [53, 36],
  [13, 15],
  [53, 29],
];

export const idx = (tx: number, ty: number) => ty * MAP_W + tx;

export function tileAt(world: Pick<World, "tiles">, tx: number, ty: number) {
  if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return T.forest;
  return world.tiles[idx(tx, ty)] as TileKind;
}

function stampPath(
  tiles: Uint8Array,
  points: ReadonlyArray<readonly [number, number]>,
) {
  for (let i = 0; i < points.length - 1; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
    for (let s = 0; s <= steps; s += 1) {
      const x = Math.round(ax + ((bx - ax) * s) / steps);
      const y = Math.round(ay + ((by - ay) * s) / steps);
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]) {
        const tx = x + dx;
        const ty = y + dy;
        if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) continue;
        const current = tiles[idx(tx, ty)];
        if (current !== T.plaza && current !== T.ice)
          tiles[idx(tx, ty)] = T.path;
      }
    }
  }
}

function trailPoints(count: number): Array<{ x: number; y: number }> {
  const segments: Array<{
    ax: number;
    ay: number;
    bx: number;
    by: number;
    len: number;
  }> = [];
  let total = 0;
  for (let i = 0; i < TRAIL.length - 1; i += 1) {
    const [ax, ay] = TRAIL[i];
    const [bx, by] = TRAIL[i + 1];
    const len = Math.abs(bx - ax) + Math.abs(by - ay);
    segments.push({ ax, ay, bx, by, len });
    total += len;
  }
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < count; i += 1) {
    let d = ((i + 0.7) / count) * total;
    for (const seg of segments) {
      if (d > seg.len) {
        d -= seg.len;
        continue;
      }
      const t = d / seg.len;
      const x = seg.ax + (seg.bx - seg.ax) * t;
      const y = seg.ay + (seg.by - seg.ay) * t;
      const horizontal = seg.ay === seg.by;
      out.push(
        horizontal
          ? { x: Math.round(x), y: y - 1 }
          : { x: x - 1, y: Math.round(y) },
      );
      break;
    }
  }
  return out;
}

export function buildWorld({ projectIds, timelineIds }: WorldInput): World {
  const rng = mulberry32(0x5eed2412);
  const tiles = new Uint8Array(MAP_W * MAP_H);

  for (let ty = 0; ty < MAP_H; ty += 1) {
    for (let tx = 0; tx < MAP_W; tx += 1) {
      const edge = Math.min(tx, ty, MAP_W - 1 - tx, MAP_H - 1 - ty);
      const wobble =
        Math.sin(tx * 0.7 + ty * 0.3) + Math.cos(ty * 0.9 - tx * 0.2);
      if (edge < 2 || (edge < 4 && wobble > 0.6)) tiles[idx(tx, ty)] = T.forest;

      const pdx = tx + 0.5 - PLAZA.tx;
      const pdy = ty + 0.5 - PLAZA.ty;
      if (pdx * pdx + pdy * pdy <= PLAZA.r * PLAZA.r)
        tiles[idx(tx, ty)] = T.plaza;

      const ldx = (tx + 0.5 - LAKE.tx) / LAKE.rx;
      const ldy = (ty + 0.5 - LAKE.ty) / LAKE.ry;
      if (ldx * ldx + ldy * ldy <= 1) tiles[idx(tx, ty)] = T.ice;
    }
  }
  for (const path of PATHS) stampPath(tiles, path);

  const props: Prop[] = [];
  const interactables: Interactable[] = [];
  const lights: Light[] = [];
  const colliders: Rect[] = [];
  const blocked = new Uint8Array(MAP_W * MAP_H);
  const block = (tx: number, ty: number, tw = 1, th = 1) => {
    for (let y = ty; y < ty + th; y += 1)
      for (let x = tx; x < tx + tw; x += 1)
        if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H) blocked[idx(x, y)] = 1;
  };

  for (const b of BUILDINGS) {
    colliders.push({
      x: b.tx * TILE,
      y: b.ty * TILE,
      w: b.tw * TILE,
      h: b.th * TILE,
    });
    block(b.tx - 1, b.ty - 3, b.tw + 2, b.th + 4);
    interactables.push({
      id: `building:${b.kind}`,
      x: (b.door.tx + 0.5) * TILE,
      y: b.door.ty * TILE + 4,
      radius: 22,
      label: BUILDING_LABELS[b.kind],
      target: { kind: "building", building: b.kind, place: b.place },
    });
    lights.push({
      x: (b.door.tx + 0.5) * TILE,
      y: b.door.ty * TILE - 6,
      radius: 46,
      warm: true,
      flicker: false,
    });
  }

  const solidProp = (
    kind: PropKind,
    id: string,
    tx: number,
    ty: number,
    w: number,
    h: number,
    variant = 0,
  ) => {
    const x = (tx + 0.5) * TILE;
    const y = (ty + 1) * TILE - 2;
    const collider = { x: x - w / 2, y: y - h, w, h };
    props.push({ id, kind, x, y, variant, collider });
    colliders.push(collider);
    block(tx, ty);
    return { x, y };
  };

  // Big tree in the middle of the plaza: 2x2 footprint.
  {
    const x = PLAZA.tx * TILE;
    const y = (PLAZA.ty + 0.6) * TILE;
    const collider = { x: x - 14, y: y - 14, w: 28, h: 14 };
    props.push({
      id: "big-tree",
      kind: "big-tree",
      x,
      y,
      variant: 0,
      collider,
    });
    colliders.push(collider);
    block(PLAZA.tx - 2, PLAZA.ty - 4, 4, 5);
    interactables.push({
      id: "big-tree",
      x,
      y: y + 6,
      radius: 28,
      label: "Admire the tree",
      target: { kind: "big-tree" },
    });
    lights.push({ x, y: y - 30, radius: 90, warm: true, flicker: false });
  }

  const add = (
    kind: PropKind,
    id: string,
    tx: number,
    ty: number,
    collider: [number, number] | null,
    interact?: Omit<Interactable, "x" | "y" | "id"> & { id?: string },
    variant = 0,
  ) => {
    const pos = collider
      ? solidProp(kind, id, tx, ty, collider[0], collider[1], variant)
      : (() => {
          const x = (tx + 0.5) * TILE;
          const y = (ty + 1) * TILE - 2;
          props.push({ id, kind, x, y, variant });
          block(tx, ty);
          return { x, y };
        })();
    if (interact) {
      interactables.push({
        ...interact,
        id: interact.id ?? id,
        x: pos.x,
        y: pos.y,
      });
    }
    return pos;
  };

  add("notice-board", "notice-board", 37, 25, [22, 6], {
    radius: 22,
    label: "Read the notice board",
    target: { kind: "place", place: "notice-board" },
  });
  add("terminal", "terminal", 26, 25, [14, 6], {
    radius: 20,
    label: "Use the terminal",
    target: { kind: "place", place: "terminal" },
  });
  {
    const fire = add("campfire", "campfire", 20, 33, [14, 6]);
    lights.push({
      x: fire.x,
      y: fire.y - 6,
      radius: 70,
      warm: true,
      flicker: true,
    });
  }
  add("fox", "fox", 22, 34, [14, 6], {
    radius: 20,
    label: "Pet the fox",
    target: { kind: "npc", npc: "fox" },
  });
  add("mailbox", "mailbox", 51, 10, [10, 6], {
    radius: 20,
    label: "Post a letter",
    target: { kind: "mailbox" },
  });
  add("reindeer", "reindeer", 51, 32, [18, 6], {
    radius: 24,
    label: "Talk to the reindeer",
    target: { kind: "npc", npc: "reindeer" },
  });
  add("elf", "elf", 10, 23, [8, 5], {
    radius: 18,
    label: "Talk to the elf",
    target: { kind: "npc", npc: "elf" },
  });
  add("guide", "guide", 36, 19, [12, 6], {
    radius: 20,
    label: "Talk to Frosty",
    target: { kind: "npc", npc: "guide" },
  });

  SNOWMEN.forEach(([tx, ty], i) => {
    const id = `snowman-${i}`;
    add(
      "snowman",
      id,
      tx,
      ty,
      [12, 6],
      {
        radius: 18,
        label: "Poke the snowman",
        target: { kind: "snowman", propId: id },
      },
      i,
    );
  });

  for (const [tx, ty] of LAMPS) {
    const pos = add("lamp", `lamp-${tx}-${ty}`, tx, ty, [4, 4]);
    lights.push({
      x: pos.x,
      y: pos.y - 24,
      radius: 52,
      warm: true,
      flicker: false,
    });
  }

  const spots = [...PRESENT_SPOTS];
  for (let i = spots.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  projectIds.slice(0, spots.length).forEach((projectId, i) => {
    const [tx, ty] = spots[i];
    const pos = add(
      "present",
      `present:${projectId}`,
      tx,
      ty,
      [12, 6],
      undefined,
      i,
    );
    interactables.push({
      id: `present:${projectId}`,
      x: pos.x,
      y: pos.y,
      radius: 20,
      label: "Unwrap the present",
      target: { kind: "present", projectId },
    });
    lights.push({
      x: pos.x,
      y: pos.y - 6,
      radius: 18,
      warm: false,
      flicker: false,
    });
  });

  trailPoints(timelineIds.length).forEach((point, i) => {
    const timelineId = timelineIds[i];
    const x = (point.x + 0.5) * TILE;
    const y = (point.y + 0.5) * TILE;
    const collider = { x: x - 3, y: y - 4, w: 6, h: 4 };
    props.push({
      id: `sign:${timelineId}`,
      kind: "signpost",
      x,
      y,
      variant: i,
      collider,
    });
    colliders.push(collider);
    block(Math.floor(point.x), Math.floor(point.y) - 1, 1, 2);
    interactables.push({
      id: `sign:${timelineId}`,
      x,
      y,
      radius: 26,
      label: "Read the signpost",
      target: { kind: "signpost", timelineId },
    });
  });

  // Keep a clear ring around the spawn and every door so trees never wall them off.
  const spawnTile = { tx: 32, ty: 38 };
  block(spawnTile.tx - 2, spawnTile.ty - 1, 5, 3);
  for (const b of BUILDINGS) block(b.door.tx - 1, b.door.ty, 3, 2);
  block(18, 32, 6, 4);

  for (let ty = 0; ty < MAP_H; ty += 1) {
    for (let tx = 0; tx < MAP_W; tx += 1) {
      const tile = tiles[idx(tx, ty)];
      if (tile === T.forest) {
        if ((tx + ty) % 2 === 0 || rng() < 0.4) {
          props.push({
            id: `f-${tx}-${ty}`,
            kind: "tree",
            x: (tx + 0.5) * TILE + (rng() - 0.5) * 8,
            y: (ty + 1) * TILE - 2 + (rng() - 0.5) * 6,
            variant: Math.floor(rng() * 4),
          });
        }
        continue;
      }
      if (tile !== T.snow || blocked[idx(tx, ty)]) continue;
      const nearPath = [
        [0, 1],
        [1, 0],
        [0, -1],
        [-1, 0],
      ].some(([dx, dy]) => tileAt({ tiles }, tx + dx, ty + dy) !== T.snow);
      if (nearPath) continue;
      const roll = rng();
      if (roll < 0.055) {
        const kind: PropKind = rng() < 0.65 ? "tree" : "pine-small";
        const x = (tx + 0.5) * TILE;
        const y = (ty + 1) * TILE - 2;
        const collider =
          kind === "tree"
            ? { x: x - 4, y: y - 5, w: 8, h: 5 }
            : { x: x - 3, y: y - 4, w: 6, h: 4 };
        props.push({
          id: `t-${tx}-${ty}`,
          kind,
          x,
          y,
          variant: Math.floor(rng() * 4),
          collider,
        });
        colliders.push(collider);
        block(tx - 1, ty - 1, 3, 3);
      } else if (roll < 0.075) {
        props.push({
          id: `d-${tx}-${ty}`,
          kind: rng() < 0.5 ? "rock" : "bush",
          x: (tx + 0.5) * TILE + (rng() - 0.5) * 6,
          y: (ty + 1) * TILE - 3,
          variant: Math.floor(rng() * 3),
        });
      }
    }
  }

  return {
    tiles,
    buildings: BUILDINGS,
    props,
    interactables,
    lights,
    colliders,
    spawn: { x: (spawnTile.tx + 0.5) * TILE, y: (spawnTile.ty + 0.6) * TILE },
  };
}

/** The player's feet box at (x, y). */
export function feetBox(x: number, y: number): Rect {
  return { x: x - 4, y: y - 3, w: 8, h: 4 };
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export function collides(world: World, box: Rect): boolean {
  const x0 = Math.floor(box.x / TILE);
  const x1 = Math.floor((box.x + box.w - 0.001) / TILE);
  const y0 = Math.floor(box.y / TILE);
  const y1 = Math.floor((box.y + box.h - 0.001) / TILE);
  for (let ty = y0; ty <= y1; ty += 1)
    for (let tx = x0; tx <= x1; tx += 1)
      if (tileAt(world, tx, ty) === T.forest) return true;
  for (const rect of world.colliders) if (overlaps(box, rect)) return true;
  return false;
}

export function nearestInteractable(
  world: World,
  x: number,
  y: number,
  skip: (item: Interactable) => boolean = () => false,
): Interactable | null {
  let best: Interactable | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const item of world.interactables) {
    if (skip(item)) continue;
    const d = Math.hypot(item.x - x, item.y - y);
    if (d <= item.radius && d < bestDistance) {
      best = item;
      bestDistance = d;
    }
  }
  return best;
}
