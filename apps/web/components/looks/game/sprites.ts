import {
  type Building,
  type BuildingKind,
  idx,
  MAP_H,
  MAP_W,
  mulberry32,
  T,
  TILE,
  tileAt,
  type World,
} from "./world";

type G = CanvasRenderingContext2D;

export const C = {
  ink: "#1b1424",
  snow: "#e6edf5",
  snowShade: "#c7d3e3",
  snowDeep: "#a8b7ce",
  sparkle: "#ffffff",
  path: "#cdbfae",
  pathDark: "#ad9c86",
  pathLight: "#e0d6c8",
  cobble: "#8b8ea0",
  cobbleLight: "#a7aabb",
  mortar: "#5d6072",
  ice: "#9fd2e6",
  iceDark: "#79b6cf",
  iceLight: "#e2f6ff",
  forestFloor: "#b3c0d4",
  pineDark: "#174230",
  pine: "#23613f",
  pineLight: "#3a8452",
  trunk: "#4b301f",
  trunkDark: "#2f1d12",
  log: "#7b4e2c",
  logDark: "#5a371d",
  logLine: "#3d2413",
  stone: "#8d91a6",
  stoneDark: "#686c82",
  stoneLight: "#b3b7c9",
  brick: "#a3473b",
  brickDark: "#7b2f27",
  roofRed: "#a8322b",
  roofRedDark: "#7a211c",
  roofBlue: "#41557e",
  roofBlueDark: "#2d3b5c",
  window: "#ffd47e",
  windowHot: "#ffb648",
  windowFrame: "#3a2416",
  door: "#4f2f1a",
  doorDark: "#331d10",
  gold: "#f6c445",
  red: "#d23c35",
  green: "#2f9a52",
  cream: "#f1e6c2",
  fox: "#d9773a",
  foxDark: "#9c4f24",
  coal: "#2a2530",
  carrot: "#f08a2c",
} as const;

export const BULB_COLORS = [
  "#ff4d47",
  "#4ddc72",
  "#ffd23f",
  "#5aa7ff",
  "#fff4dc",
];

export type Sprite = HTMLCanvasElement;

export function canvas(w: number, h: number): [Sprite, G] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (!g) throw new Error("2D canvas unavailable");
  g.imageSmoothingEnabled = false;
  return [c, g];
}

export function px(
  g: G,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
) {
  g.fillStyle = color;
  g.fillRect(Math.round(x), Math.round(y), w, h);
}

const hash = (x: number, y: number, s = 0) => {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/* ---------------------------------------------------------------- ground */

export function renderGround(world: World): Sprite {
  const [c, g] = canvas(MAP_W * TILE, MAP_H * TILE);
  for (let ty = 0; ty < MAP_H; ty += 1) {
    for (let tx = 0; tx < MAP_W; tx += 1) {
      const kind = world.tiles[idx(tx, ty)];
      const x = tx * TILE;
      const y = ty * TILE;
      if (kind === T.forest) {
        px(g, x, y, TILE, TILE, C.forestFloor);
        for (let i = 0; i < 6; i += 1) {
          const sx = Math.floor(hash(tx, ty, i) * TILE);
          const sy = Math.floor(hash(ty, tx, i + 9) * TILE);
          px(g, x + sx, y + sy, 1, 1, C.snowDeep);
        }
        continue;
      }
      px(g, x, y, TILE, TILE, C.snow);
      for (let i = 0; i < 7; i += 1) {
        const sx = Math.floor(hash(tx, ty, i) * TILE);
        const sy = Math.floor(hash(ty, tx, i + 3) * TILE);
        px(
          g,
          x + sx,
          y + sy,
          i < 2 ? 2 : 1,
          1,
          i === 0 ? C.sparkle : C.snowShade,
        );
      }
      if (kind === T.path) drawPathTile(g, world, tx, ty);
      else if (kind === T.plaza) drawPlazaTile(g, tx, ty);
      else if (kind === T.ice) drawIceTile(g, world, tx, ty);
    }
  }
  // Soft shade where open snow meets the forest wall.
  for (let ty = 0; ty < MAP_H; ty += 1) {
    for (let tx = 0; tx < MAP_W; tx += 1) {
      if (world.tiles[idx(tx, ty)] === T.forest) continue;
      if (tileAt(world, tx, ty - 1) === T.forest) {
        px(g, tx * TILE, ty * TILE, TILE, 3, C.snowShade);
        px(g, tx * TILE, ty * TILE, TILE, 1, C.snowDeep);
      }
    }
  }
  return c;
}

function drawPathTile(g: G, world: World, tx: number, ty: number) {
  const x = tx * TILE;
  const y = ty * TILE;
  const same = (dx: number, dy: number) => {
    const k = tileAt(world, tx + dx, ty + dy);
    return k === T.path || k === T.plaza;
  };
  const inset = (open: boolean) => (open ? 0 : 2);
  const l = inset(same(-1, 0));
  const r = inset(same(1, 0));
  const t = inset(same(0, -1));
  const b = inset(same(0, 1));
  px(g, x + l, y + t, TILE - l - r, TILE - t - b, C.path);
  for (let i = 0; i < 5; i += 1) {
    const sx = 2 + Math.floor(hash(tx, ty, i + 20) * (TILE - 4));
    const sy = 2 + Math.floor(hash(ty, tx, i + 30) * (TILE - 4));
    px(g, x + sx, y + sy, 2, 1, i % 2 ? C.pathDark : C.pathLight);
  }
  if (!same(0, -1)) px(g, x + l, y + t, TILE - l - r, 1, C.pathDark);
}

function drawPlazaTile(g: G, tx: number, ty: number) {
  const x = tx * TILE;
  const y = ty * TILE;
  px(g, x, y, TILE, TILE, C.mortar);
  for (let row = 0; row < 4; row += 1) {
    const offset = (row + ty) % 2 ? 4 : 0;
    for (let col = -1; col < 3; col += 1) {
      const bx = x + col * 8 + offset;
      const by = y + row * 4;
      const cx0 = Math.max(bx + 1, x);
      const cx1 = Math.min(bx + 7, x + TILE);
      if (cx1 <= cx0) continue;
      const light = hash(tx * 4 + col, ty * 4 + row, 7) > 0.5;
      px(g, cx0, by + 1, cx1 - cx0, 3, light ? C.cobbleLight : C.cobble);
      if (hash(tx * 4 + col, ty * 4 + row, 8) > 0.6)
        px(g, cx0, by + 1, cx1 - cx0, 1, C.snow);
    }
  }
}

function drawIceTile(g: G, world: World, tx: number, ty: number) {
  const x = tx * TILE;
  const y = ty * TILE;
  px(g, x, y, TILE, TILE, C.ice);
  const band = (tx + ty) % 5;
  if (band === 0) px(g, x, y + 5, TILE, 2, C.iceDark);
  if (hash(tx, ty, 41) > 0.55) {
    const sx = Math.floor(hash(tx, ty, 42) * 10);
    px(g, x + sx, y + 3, 4, 1, C.iceLight);
    px(g, x + sx + 2, y + 4, 4, 1, C.iceLight);
  }
  if (hash(tx, ty, 43) > 0.8) {
    let cx = x + 3 + Math.floor(hash(tx, ty, 44) * 8);
    for (let i = 0; i < 6; i += 1) {
      px(g, cx, y + 6 + i, 1, 1, C.iceDark);
      cx += hash(tx, ty, 50 + i) > 0.5 ? 1 : -1;
    }
  }
  const edge = (dx: number, dy: number) =>
    tileAt(world, tx + dx, ty + dy) !== T.ice;
  if (edge(0, -1)) {
    px(g, x, y, TILE, 3, C.snow);
    px(g, x, y + 3, TILE, 1, C.iceLight);
  }
  if (edge(0, 1)) px(g, x, y + TILE - 2, TILE, 2, C.snowShade);
  if (edge(-1, 0)) px(g, x, y, 2, TILE, C.snow);
  if (edge(1, 0)) px(g, x + TILE - 2, y, 2, TILE, C.snow);
}

/* -------------------------------------------------------------- trees */

const TREE_TINTS: ReadonlyArray<readonly [string, string, string]> = [
  [C.pineDark, C.pine, C.pineLight],
  ["#16403a", "#1f5d52", "#2e7c69"],
  ["#1f4a2a", "#356b2f", "#4f8a3d"],
  ["#153526", "#1d5036", "#2b6b49"],
];

export function makeTree(variant: number, small = false): Sprite {
  const rng = mulberry32(variant * 97 + (small ? 13 : 0));
  const w = small ? 16 : 24;
  const h = small ? 22 : 38 + (variant % 2) * 4;
  const [c, g] = canvas(w, h);
  const [dark, mid, light] = TREE_TINTS[variant % TREE_TINTS.length];
  const cx = w / 2;
  px(g, cx - 2, h - 6, 4, 6, C.trunk);
  px(g, cx - 2, h - 6, 1, 6, C.trunkDark);
  const tiers = small ? 3 : 4;
  const top = 1;
  const bottom = h - 5;
  for (let i = 0; i < tiers; i += 1) {
    const t0 = top + ((bottom - top) * i) / tiers - (i > 0 ? 3 : 0);
    const t1 = top + ((bottom - top) * (i + 1)) / tiers;
    const maxHalf = (w / 2 - 1) * (0.45 + (0.55 * (i + 1)) / tiers);
    for (let y = Math.floor(t0); y < t1; y += 1) {
      const p = (y - t0) / (t1 - t0);
      const half = Math.max(1, Math.round(maxHalf * (0.25 + 0.75 * p)));
      px(g, cx - half, y, half * 2, 1, mid);
      px(g, cx - half, y, Math.max(1, Math.floor(half * 0.6)), 1, dark);
      px(
        g,
        cx + Math.floor(half * 0.3),
        y,
        Math.max(1, Math.floor(half * 0.4)),
        1,
        light,
      );
      px(g, cx - half - 1, y, 1, 1, C.ink);
      px(g, cx + half, y, 1, 1, C.ink);
    }
    const sy = Math.floor(t0) + 1;
    const snowHalf = Math.round(maxHalf * 0.55);
    px(g, cx - snowHalf, sy + 1, snowHalf * 2, 2, C.snow);
    px(g, cx - snowHalf + 1, sy + 3, Math.max(2, snowHalf), 1, C.snowShade);
    const by = Math.floor(t1) - 1;
    const bh = Math.round(maxHalf);
    for (let s = -bh; s <= bh; s += 3) {
      if (rng() < 0.55) px(g, cx + s, by, 2, 1, C.snow);
    }
  }
  px(g, cx - 1, 0, 2, 2, C.snow);
  return c;
}

export interface BigTreeSprite {
  sprite: Sprite;
  ornaments: Array<{ x: number; y: number; color: number }>;
  star: { x: number; y: number };
}

export function makeBigTree(): BigTreeSprite {
  const w = 64;
  const h = 92;
  const [c, g] = canvas(w, h);
  const cx = w / 2;
  px(g, cx - 4, h - 10, 8, 10, C.trunk);
  px(g, cx - 4, h - 10, 2, 10, C.trunkDark);
  px(g, cx - 9, h - 4, 18, 4, "#8a2b26");
  px(g, cx - 9, h - 4, 18, 1, C.gold);
  const ornaments: BigTreeSprite["ornaments"] = [];
  const tiers = 5;
  const top = 8;
  const bottom = h - 9;
  const rng = mulberry32(2412);
  for (let i = 0; i < tiers; i += 1) {
    const t0 = top + ((bottom - top) * i) / tiers - (i > 0 ? 4 : 0);
    const t1 = top + ((bottom - top) * (i + 1)) / tiers;
    const maxHalf = 30 * (0.35 + (0.65 * (i + 1)) / tiers);
    for (let y = Math.floor(t0); y < t1; y += 1) {
      const p = (y - t0) / (t1 - t0);
      const half = Math.max(1, Math.round(maxHalf * (0.3 + 0.7 * p)));
      px(g, cx - half, y, half * 2, 1, C.pine);
      px(g, cx - half, y, Math.floor(half * 0.55), 1, C.pineDark);
      px(
        g,
        cx + Math.floor(half * 0.35),
        y,
        Math.floor(half * 0.35),
        1,
        C.pineLight,
      );
      px(g, cx - half - 1, y, 1, 1, C.ink);
      px(g, cx + half, y, 1, 1, C.ink);
    }
    const by = Math.floor(t1) - 2;
    const bh = Math.round(maxHalf * 0.95);
    for (let s = -bh; s <= bh; s += 2)
      if (rng() < 0.6) px(g, cx + s, by, 2, 2, C.snow);
    // Garland: a sagging gold line across each tier.
    const gy0 = t0 + (t1 - t0) * 0.55;
    const gHalf = Math.round(maxHalf * (0.3 + 0.7 * 0.55)) - 1;
    for (let s = -gHalf; s <= gHalf; s += 1) {
      const sag = Math.round(2.5 * (1 - (s / gHalf) ** 2));
      px(g, cx + s, gy0 + sag, 1, 1, C.gold);
    }
    const count = 3 + i * 2;
    for (let k = 0; k < count; k += 1) {
      const p = 0.3 + rng() * 0.65;
      const y = Math.round(t0 + (t1 - t0) * p);
      const half = Math.round(maxHalf * (0.3 + 0.7 * p)) - 3;
      ornaments.push({
        x: Math.round(cx + (rng() * 2 - 1) * half),
        y,
        color: Math.floor(rng() * BULB_COLORS.length),
      });
    }
  }
  return { sprite: c, ornaments, star: { x: cx, y: 5 } };
}

export function drawStar(g: G, x: number, y: number, lit: boolean, t: number) {
  const color = lit ? C.gold : "#6e6650";
  px(g, x - 1, y - 5, 2, 10, color);
  px(g, x - 5, y - 1, 10, 2, color);
  px(g, x - 3, y - 3, 6, 6, color);
  if (lit) {
    px(g, x - 1, y - 1, 2, 2, "#fffbe6");
    const s = Math.sin(t * 4) > 0 ? 1 : 0;
    px(g, x - 7 - s, y, 2, 1, "#fff4c0");
    px(g, x + 5 + s, y, 2, 1, "#fff4c0");
    px(g, x, y - 7 - s, 1, 2, "#fff4c0");
  }
}

/* ----------------------------------------------------------- buildings */

export interface BuildingSprite {
  sprite: Sprite;
  /** Offsets from the footprint's top-left, in pixels. */
  ox: number;
  bulbs: Array<{ x: number; y: number; color: number }>;
  windows: Array<{ x: number; y: number; w: number; h: number }>;
  chimney?: { x: number; y: number };
  clock?: { x: number; y: number; r: number };
}

function logWall(g: G, x: number, y: number, w: number, h: number) {
  for (let row = 0; row < h; row += 4) {
    px(g, x, y + row, w, 4, row % 8 ? C.log : C.logDark);
    px(g, x, y + row + 3, w, 1, C.logLine);
  }
  px(g, x, y, 1, h, C.ink);
  px(g, x + w - 1, y, 1, h, C.ink);
}

function stoneWall(
  g: G,
  x: number,
  y: number,
  w: number,
  h: number,
  base: string,
  dark: string,
  light: string,
) {
  px(g, x, y, w, h, base);
  for (let row = 0; row < h; row += 5) {
    const off = (row / 5) % 2 ? 5 : 0;
    px(g, x, y + row + 4, w, 1, dark);
    for (let col = off; col < w; col += 10) px(g, x + col, y + row, 1, 4, dark);
    for (let col = off + 2; col < w; col += 10)
      if (hash(col, row, x) > 0.6) px(g, x + col, y + row + 1, 3, 1, light);
  }
  px(g, x, y, 1, h, C.ink);
  px(g, x + w - 1, y, 1, h, C.ink);
}

function windowAt(
  g: G,
  x: number,
  y: number,
  w: number,
  h: number,
  out: BuildingSprite["windows"],
) {
  px(g, x - 1, y - 1, w + 2, h + 2, C.windowFrame);
  px(g, x, y, w, h, C.window);
  px(g, x, y + h - 2, w, 2, C.windowHot);
  px(g, x + Math.floor(w / 2), y, 1, h, C.windowFrame);
  px(g, x, y + Math.floor(h / 2), w, 1, C.windowFrame);
  px(g, x - 2, y + h + 1, w + 4, 2, C.snow);
  out.push({ x, y, w, h });
}

function door(
  g: G,
  x: number,
  y: number,
  w: number,
  h: number,
  wreath: boolean,
) {
  px(g, x - 1, y - 1, w + 2, h + 1, C.ink);
  px(g, x, y, w, h, C.door);
  px(g, x + Math.floor(w / 2), y, 1, h, C.doorDark);
  px(g, x + w - 3, y + Math.floor(h / 2), 1, 1, C.gold);
  if (wreath) {
    const cx = x + Math.floor(w / 2);
    const cy = y + 5;
    for (let a = 0; a < 12; a += 1) {
      const ang = (a / 12) * Math.PI * 2;
      px(
        g,
        cx + Math.round(Math.cos(ang) * 3) - 1,
        cy + Math.round(Math.sin(ang) * 3) - 1,
        2,
        2,
        C.green,
      );
    }
    px(g, cx - 1, cy + 3, 2, 2, C.red);
  }
}

function gableRoof(
  g: G,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  dark: string,
  bulbs: BuildingSprite["bulbs"],
) {
  const cx = x + w / 2;
  for (let row = 0; row < h; row += 1) {
    const half = Math.round(((row + 1) / h) * (w / 2));
    px(g, cx - half, y + row, half * 2, 1, row % 3 === 2 ? dark : color);
    px(g, cx - half - 1, y + row, 1, 1, C.ink);
    px(g, cx + half, y + row, 1, 1, C.ink);
  }
  // Thick snow cap with drips.
  for (let row = 0; row < h; row += 1) {
    const half = Math.round(((row + 1) / h) * (w / 2));
    const depth = row < h * 0.55 ? half : Math.round(half * 0.7);
    if (row < h - 2)
      px(
        g,
        cx - depth,
        y + row,
        depth * 2,
        1,
        row % 4 === 3 ? C.snowShade : C.snow,
      );
  }
  px(g, x - 2, y + h, w + 4, 3, C.snow);
  for (let s = 0; s < w + 4; s += 5)
    px(g, x - 2 + s, y + h + 3, 2, 1 + ((s * 7) % 3), C.snow);
  for (let s = 2; s < w; s += 6) {
    const sag = (s / 6) % 2 ? 1 : 0;
    bulbs.push({
      x: x + s,
      y: y + h + 4 + sag,
      color: (s / 6) % BULB_COLORS.length,
    });
  }
}

export function makeBuilding(b: Building): BuildingSprite {
  const W = b.tw * TILE;
  const H = b.th * TILE;
  const out = { bulbs: [], windows: [] } as Pick<
    BuildingSprite,
    "bulbs" | "windows"
  >;
  switch (b.kind) {
    case "cabin": {
      const roof = 40;
      const [c, g] = canvas(W + 8, H + roof);
      const ox = 4;
      const wallY = roof;
      px(g, ox + W - 30, 6, 10, 22, C.stoneDark);
      px(g, ox + W - 30, 6, 10, 3, C.snow);
      logWall(g, ox, wallY, W, H);
      gableRoof(
        g,
        ox - 2,
        4,
        W + 4,
        roof - 4,
        C.roofRed,
        C.roofRedDark,
        out.bulbs,
      );
      windowAt(g, ox + 12, wallY + 18, 14, 12, out.windows);
      windowAt(g, ox + W - 26, wallY + 18, 14, 12, out.windows);
      const dx = (b.door.tx - b.tx) * TILE + 2;
      door(g, ox + dx, wallY + H - 24, 12, 24, true);
      px(g, ox + dx - 2, wallY + H - 1, 16, 1, C.snowShade);
      return { sprite: c, ox: -ox, ...out, chimney: { x: ox + W - 25, y: 4 } };
    }
    case "workshop": {
      const roof = 36;
      const [c, g] = canvas(W + 8, H + roof + 2);
      const ox = 4;
      const wallY = roof + 2;
      stoneWall(g, ox, wallY, W, 12, C.stone, C.stoneDark, C.stoneLight);
      logWall(g, ox, wallY + 12, W, H - 12);
      gableRoof(
        g,
        ox - 2,
        6,
        W + 4,
        roof - 4,
        C.roofRed,
        C.roofRedDark,
        out.bulbs,
      );
      windowAt(g, ox + 10, wallY + 24, 12, 12, out.windows);
      windowAt(g, ox + W - 22, wallY + 24, 12, 12, out.windows);
      const dx = (b.door.tx - b.tx) * TILE - 4;
      door(g, ox + dx, wallY + H - 30, 24, 30, false);
      px(g, ox + dx + 11, wallY + H - 30, 2, 30, C.doorDark);
      // Sign: a gift on a board.
      const sx = ox + W / 2 - 10;
      px(g, sx - 1, wallY + 2, 22, 12, C.ink);
      px(g, sx, wallY + 3, 20, 10, C.cream);
      px(g, sx + 6, wallY + 5, 8, 7, C.red);
      px(g, sx + 9, wallY + 5, 2, 7, C.gold);
      px(g, sx + 6, wallY + 7, 8, 1, C.gold);
      return { sprite: c, ox: -ox, ...out, chimney: { x: ox + 14, y: 8 } };
    }
    case "library": {
      const roof = 34;
      const [c, g] = canvas(W + 8, H + roof + 2);
      const ox = 4;
      const wallY = roof + 2;
      stoneWall(g, ox, wallY, W, H, C.stone, C.stoneDark, C.stoneLight);
      gableRoof(
        g,
        ox - 2,
        6,
        W + 4,
        roof - 4,
        C.roofBlue,
        C.roofBlueDark,
        out.bulbs,
      );
      // Round window under the gable.
      const rx = ox + W / 2;
      for (let a = 0; a < 20; a += 1) {
        const ang = (a / 20) * Math.PI * 2;
        px(
          g,
          rx + Math.round(Math.cos(ang) * 5),
          wallY - 8 + Math.round(Math.sin(ang) * 5),
          1,
          1,
          C.windowFrame,
        );
      }
      px(g, rx - 3, wallY - 11, 6, 6, C.window);
      windowAt(g, ox + 8, wallY + 16, 10, 16, out.windows);
      windowAt(g, ox + 24, wallY + 16, 10, 16, out.windows);
      windowAt(g, ox + W - 34, wallY + 16, 10, 16, out.windows);
      windowAt(g, ox + W - 18, wallY + 16, 10, 16, out.windows);
      const dx = (b.door.tx - b.tx) * TILE + 1;
      door(g, ox + dx, wallY + H - 26, 14, 26, true);
      // Open book sign.
      px(g, rx - 9, wallY + 2, 18, 10, C.ink);
      px(g, rx - 8, wallY + 3, 7, 8, C.cream);
      px(g, rx + 1, wallY + 3, 7, 8, C.cream);
      for (let l = 0; l < 3; l += 1) {
        px(g, rx - 7, wallY + 5 + l * 2, 5, 1, C.stoneDark);
        px(g, rx + 2, wallY + 5 + l * 2, 5, 1, C.stoneDark);
      }
      return { sprite: c, ox: -ox, ...out };
    }
    case "post-office": {
      const roof = 30;
      const [c, g] = canvas(W + 8, H + roof + 2);
      const ox = 4;
      const wallY = roof + 2;
      stoneWall(g, ox, wallY, W, H, C.brick, C.brickDark, "#c0665a");
      gableRoof(g, ox - 2, 6, W + 4, roof - 4, "#3e5a46", "#2b4232", out.bulbs);
      windowAt(g, ox + 8, wallY + 18, 12, 12, out.windows);
      windowAt(g, ox + W - 20, wallY + 18, 12, 12, out.windows);
      const dx = (b.door.tx - b.tx) * TILE + 2;
      door(g, ox + dx, wallY + H - 24, 12, 24, true);
      const sx = ox + W / 2 - 9;
      px(g, sx - 1, wallY + 2, 20, 12, C.ink);
      px(g, sx, wallY + 3, 18, 10, C.cream);
      px(g, sx + 3, wallY + 5, 12, 7, "#f7f1de");
      for (let i = 0; i < 6; i += 1) {
        px(g, sx + 3 + i, wallY + 5 + Math.floor(i / 1.5), 1, 1, C.red);
        px(g, sx + 14 - i, wallY + 5 + Math.floor(i / 1.5), 1, 1, C.red);
      }
      return { sprite: c, ox: -ox, ...out };
    }
    case "clock-tower": {
      const tower = 56;
      const spire = 26;
      const [c, g] = canvas(W + 8, H + tower + spire);
      const ox = 4;
      const top = spire;
      stoneWall(
        g,
        ox + 4,
        top,
        W - 8,
        tower + H,
        C.stone,
        C.stoneDark,
        C.stoneLight,
      );
      for (let row = 0; row < spire; row += 1) {
        const half = Math.round(((row + 1) / spire) * (W / 2 + 2));
        px(
          g,
          ox + W / 2 - half,
          row,
          half * 2,
          1,
          row % 3 ? C.roofBlue : C.roofBlueDark,
        );
        px(
          g,
          ox + W / 2 - half,
          row,
          Math.max(1, Math.floor(half / 2)),
          1,
          C.snow,
        );
      }
      px(g, ox - 2, spire - 1, W + 4, 3, C.snow);
      const clock = { x: ox + W / 2, y: top + 16, r: 11 };
      for (let a = 0; a < 40; a += 1) {
        const ang = (a / 40) * Math.PI * 2;
        px(
          g,
          clock.x + Math.round(Math.cos(ang) * (clock.r + 1)) - 1,
          clock.y + Math.round(Math.sin(ang) * (clock.r + 1)) - 1,
          2,
          2,
          C.ink,
        );
      }
      for (let yy = -clock.r; yy <= clock.r; yy += 1) {
        const half = Math.floor(Math.sqrt(clock.r * clock.r - yy * yy));
        px(g, clock.x - half, clock.y + yy, half * 2, 1, C.cream);
      }
      for (let h = 0; h < 12; h += 1) {
        const ang = (h / 12) * Math.PI * 2;
        px(
          g,
          clock.x + Math.round(Math.cos(ang) * (clock.r - 2)),
          clock.y + Math.round(Math.sin(ang) * (clock.r - 2)),
          1,
          1,
          C.ink,
        );
      }
      windowAt(g, ox + W / 2 - 4, top + 36, 8, 12, out.windows);
      const dx = (b.door.tx - b.tx) * TILE + 2;
      door(g, ox + dx, top + tower + H - 22, 12, 22, true);
      for (let s = 0; s < W - 8; s += 6)
        out.bulbs.push({
          x: ox + 6 + s,
          y: top + 32 + ((s / 6) % 2),
          color: (s / 6) % 5,
        });
      return { sprite: c, ox: -ox, ...out, clock };
    }
  }
}

export const buildingSpriteKinds: BuildingKind[] = [
  "cabin",
  "workshop",
  "library",
  "post-office",
  "clock-tower",
];

/* ---------------------------------------------------------------- props */

export function makeLamp(): Sprite {
  const [c, g] = canvas(10, 32);
  px(g, 4, 8, 2, 24, "#2b2f3a");
  px(g, 3, 29, 4, 3, "#2b2f3a");
  px(g, 1, 2, 8, 8, C.ink);
  px(g, 2, 3, 6, 6, C.window);
  px(g, 2, 7, 6, 2, C.windowHot);
  px(g, 0, 0, 10, 3, C.snow);
  px(g, 3, 14, 5, 2, C.green);
  px(g, 4, 16, 3, 2, C.red);
  return c;
}

export function makeSnowman(variant: number, hatless: boolean): Sprite {
  const [c, g] = canvas(18, 30);
  const o = 4;
  const ball = (cx: number, cy: number, r: number) => {
    for (let y = -r; y <= r; y += 1) {
      const half = Math.floor(Math.sqrt(r * r - y * y));
      px(g, cx - half - 1, o + cy + y, half * 2 + 2, 1, C.ink);
    }
    for (let y = -r + 1; y <= r - 1; y += 1) {
      const half = Math.floor(Math.sqrt((r - 1) * (r - 1) - y * y));
      px(g, cx - half, o + cy + y, half * 2, 1, C.snow);
      px(
        g,
        cx + Math.floor(half / 3),
        o + cy + y,
        Math.ceil(half * 0.66),
        1,
        C.snowShade,
      );
    }
  };
  ball(9, 20, 6);
  ball(9, 11, 5);
  ball(9, 4, 4);
  const scarf = [C.red, C.green, "#5aa7ff"][variant % 3];
  px(g, 5, o + 7, 8, 2, scarf);
  px(g, 10, o + 8, 2, 5, scarf);
  px(g, 7, o + 3, 1, 1, C.coal);
  px(g, 10, o + 3, 1, 1, C.coal);
  px(g, 9, o + 5, 3, 1, C.carrot);
  px(g, 9, o + 11, 1, 1, C.coal);
  px(g, 9, o + 14, 1, 1, C.coal);
  px(g, 1, o + 10, 4, 1, C.trunk);
  px(g, 13, o + 9, 4, 1, C.trunk);
  if (!hatless) {
    px(g, 5, o, 8, 1, C.ink);
    px(g, 6, o - 4, 6, 4, C.ink);
    px(g, 6, o - 1, 6, 1, C.red);
  }
  return c;
}

export function makeGuide(): Sprite {
  const [c, g] = canvas(22, 34);
  const snowman = makeSnowman(1, true);
  g.drawImage(snowman, 2, 4);
  px(g, 6, 7, 10, 2, C.ink);
  px(g, 8, 1, 6, 6, C.ink);
  px(g, 8, 5, 6, 1, C.red);
  px(g, 15, 8, 1, 22, C.trunk);
  px(g, 13, 26, 5, 4, "#c9a35a");
  return c;
}

export function makePresent(variant: number, opened: boolean): Sprite {
  const [c, g] = canvas(16, 16);
  const box = [C.red, "#3f7fd8", C.green, "#a05ad8", C.gold][variant % 5];
  const ribbon = variant % 5 === 4 ? C.red : variant % 2 ? C.gold : C.cream;
  if (opened) {
    px(g, 2, 9, 12, 7, C.ink);
    px(g, 3, 10, 10, 6, box);
    px(g, 7, 10, 2, 6, ribbon);
    px(g, 3, 10, 10, 1, "#00000055");
    px(g, 0, 6, 6, 3, box);
    px(g, 0, 6, 6, 1, ribbon);
    return c;
  }
  px(g, 2, 6, 12, 10, C.ink);
  px(g, 3, 7, 10, 8, box);
  px(g, 3, 7, 10, 2, C.snow);
  px(g, 7, 7, 2, 8, ribbon);
  px(g, 3, 10, 10, 1, ribbon);
  px(g, 4, 3, 3, 3, ribbon);
  px(g, 9, 3, 3, 3, ribbon);
  px(g, 7, 4, 2, 2, ribbon);
  return c;
}

export function makeSignpost(): Sprite {
  const [c, g] = canvas(16, 20);
  px(g, 7, 6, 2, 14, C.trunk);
  px(g, 1, 3, 14, 7, C.ink);
  px(g, 2, 4, 12, 5, "#9a6b3e");
  px(g, 2, 4, 12, 1, C.snow);
  px(g, 4, 6, 8, 1, "#5e3a20");
  px(g, 13, 5, 3, 3, "#9a6b3e");
  return c;
}

export function makeNoticeBoard(): Sprite {
  const [c, g] = canvas(28, 26);
  px(g, 3, 10, 2, 16, C.trunk);
  px(g, 23, 10, 2, 16, C.trunk);
  px(g, 0, 2, 28, 16, C.ink);
  px(g, 1, 3, 26, 14, "#8a5a32");
  px(g, 0, 0, 28, 3, C.snow);
  px(g, 3, 5, 7, 8, C.cream);
  px(g, 12, 6, 6, 9, "#dfe9f5");
  px(g, 20, 5, 5, 6, "#ffd8a8");
  px(g, 6, 5, 1, 1, C.red);
  px(g, 14, 6, 1, 1, C.green);
  px(g, 22, 5, 1, 1, "#5aa7ff");
  return c;
}

export function makeTerminal(): Sprite {
  const [c, g] = canvas(18, 24);
  px(g, 2, 4, 14, 20, C.ink);
  px(g, 3, 5, 12, 18, C.stoneDark);
  px(g, 4, 7, 10, 8, "#0d1a14");
  px(g, 2, 2, 14, 3, C.snow);
  px(g, 5, 17, 8, 2, C.stone);
  return c;
}

export function makeMailbox(): Sprite {
  const [c, g] = canvas(12, 22);
  px(g, 5, 10, 2, 12, "#2b2f3a");
  px(g, 1, 2, 10, 10, C.ink);
  px(g, 2, 3, 8, 8, C.red);
  px(g, 2, 3, 8, 2, C.snow);
  px(g, 3, 7, 6, 1, C.ink);
  px(g, 10, 5, 2, 3, C.gold);
  return c;
}

export function makeRock(variant: number): Sprite {
  const [c, g] = canvas(12, 8);
  if (variant % 2) {
    px(g, 1, 2, 10, 6, C.ink);
    px(g, 2, 3, 8, 5, "#2f6b47");
    px(g, 2, 2, 8, 2, C.snow);
    px(g, 3, 5, 1, 1, C.red);
    px(g, 7, 6, 1, 1, C.red);
  } else {
    px(g, 2, 3, 8, 5, C.ink);
    px(g, 3, 4, 6, 4, C.stoneDark);
    px(g, 3, 3, 6, 2, C.snow);
  }
  return c;
}

export function makeReindeer(frame: number): Sprite {
  const [c, g] = canvas(24, 22);
  const body = "#8a5a35";
  const dark = "#5e3a20";
  px(g, 4, 9, 14, 7, C.ink);
  px(g, 5, 10, 12, 5, body);
  px(g, 5, 14, 12, 1, dark);
  const legs = frame % 2 ? [5, 8, 13, 16] : [6, 8, 14, 15];
  for (const lx of legs) px(g, lx, 15, 1, 6, dark);
  px(g, 15, 4, 6, 7, C.ink);
  px(g, 16, 5, 5, 5, body);
  px(g, 20, 7, 3, 2, body);
  px(g, 18, 6, 1, 1, C.ink);
  px(g, 15, 0, 1, 5, C.cream);
  px(g, 13, 1, 3, 1, C.cream);
  px(g, 19, 0, 1, 5, C.cream);
  px(g, 19, 1, 3, 1, C.cream);
  px(g, 4, 10, 2, 2, C.cream);
  px(g, 5, 9, 10, 1, C.snow);
  return c;
}

export function makeElf(frame: number): Sprite {
  const [c, g] = canvas(12, 18);
  px(g, 4, 0, 2, 2, C.cream);
  px(g, 4, 2, 4, 2, C.green);
  px(g, 3, 4, 6, 2, C.green);
  px(g, 3, 6, 6, 4, "#f0c39a");
  px(g, 4, 7, 1, 1, C.ink);
  px(g, 7, 7, 1, 1, C.ink);
  px(g, 2, 10, 8, 5, C.green);
  px(g, 2, 12, 8, 1, C.gold);
  px(g, 3, 15, 2, 3, frame % 2 ? C.red : "#8a2b26");
  px(g, 7, 15, 2, 3, frame % 2 ? "#8a2b26" : C.red);
  return c;
}

const FOX = [
  "............kk..kk..",
  "...........kOk.kOk..",
  "......kkkkkkoooook..",
  "....kkoooooooowoook.",
  "...koooooooooowwkwk.",
  "..koOooooooooowwwk..",
  ".kwkOoooooooooook...",
  "kwwwkOOoooooooOk....",
  "kwwwwkkkkkkkkkk.....",
  ".kkkk...............",
];

const FOX_PALETTE: Record<string, string> = {
  k: C.ink,
  o: C.fox,
  O: C.foxDark,
  w: C.cream,
};

export function makeFox(breath: number): Sprite {
  const [c, g] = canvas(20, 12);
  FOX.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      const color = FOX_PALETTE[row[x]];
      if (!color) continue;
      const lift = breath && y <= 3 && x >= 4 && x <= 11 ? 1 : 0;
      px(g, x, y + 2 - lift, 1, 1, color);
    }
  });
  return c;
}

/* --------------------------------------------------------------- player */

const PLAYER_PALETTE: Record<string, string> = {
  k: C.ink,
  w: "#f4efe6",
  r: "#c8352e",
  R: "#8e2421",
  s: "#f0c39a",
  S: "#c98e6a",
  h: "#3b2a1e",
  e: C.ink,
  g: "#2f8a4c",
  G: "#1f6339",
  c: "#3a4f7a",
  C: "#26355a",
  p: "#2b2433",
  b: "#4e3a28",
};

const HEAD_DOWN = [
  "....kwwk....",
  "...krrrrk...",
  "..krrrrRrk..",
  "..kwwwwwwk..",
  "..khsssshk..",
  "..ksessesk..",
  "..kSssssSk..",
  "...kgggggk..",
];
const HEAD_UP = [
  "....kwwk....",
  "...krrrrk...",
  "..krRrrrrk..",
  "..kwwwwwwk..",
  "..khhhhhhk..",
  "..khhhhhhk..",
  "..kShhhhSk..",
  "...kgggggk..",
];
const HEAD_SIDE = [
  "...kwwk.....",
  "...krrrk....",
  "..krrrrRk...",
  "..kwwwwwwk..",
  "..khhssssk..",
  "..khhsesk...",
  "..khSsssk...",
  "...kggggk...",
];
const BODY_FRONT = [
  "..kcgGcccck.",
  ".kCccGcccCk.",
  ".krCcccccrk.",
  "..kCccccCk..",
];
const BODY_SIDE = [
  "..kcccgk....",
  "..kCcccGk...",
  "..kCccrk....",
  "..kCccck....",
];
const LEGS_FRONT = [
  ["..kppppppk..", "..kppkkppk..", "..kbbk.kbbk.", "..kkkk.kkkk."],
  ["..kppppppk..", "..kppk.kpk..", "..kbbk..kk..", "..kkkk......"],
  ["..kppppppk..", "..kpk.kppk..", "...kk.kbbk..", "......kkkk.."],
];
const LEGS_SIDE = [
  ["..kpppk.....", "..kppk......", "..kbbk......", "..kkkk......"],
  ["..kpppk.....", ".kpk.kpk....", ".kbk..kbk...", ".kk....kk..."],
  ["..kpppk.....", "..kpkpk.....", "..kbkbk.....", "..kkkkk....."],
];

export type Facing = "down" | "up" | "left" | "right";

function paint(
  g: G,
  rows: readonly string[],
  ox: number,
  oy: number,
  mirror: boolean,
) {
  rows.forEach((row, y) => {
    const padded = row.padEnd(12, ".").slice(0, 12);
    for (let x = 0; x < 12; x += 1) {
      const ch = padded[mirror ? 11 - x : x];
      const color = PLAYER_PALETTE[ch];
      if (color) px(g, ox + x, oy + y, 1, 1, color);
    }
  });
}

/** 4 facings × 3 frames, each 12×16. Frame 0 stands, 1–2 step. */
export function makePlayerSheet(): Sprite {
  const [c, g] = canvas(12 * 3, 16 * 4);
  const facings: Facing[] = ["down", "up", "left", "right"];
  facings.forEach((facing, row) => {
    for (let frame = 0; frame < 3; frame += 1) {
      const ox = frame * 12;
      const oy = row * 16;
      const side = facing === "left" || facing === "right";
      const mirror = facing === "left";
      const head =
        facing === "down" ? HEAD_DOWN : facing === "up" ? HEAD_UP : HEAD_SIDE;
      paint(g, head, ox, oy, mirror);
      paint(g, side ? BODY_SIDE : BODY_FRONT, ox, oy + 8, mirror);
      paint(g, (side ? LEGS_SIDE : LEGS_FRONT)[frame], ox, oy + 12, mirror);
    }
  });
  return c;
}

export const facingRow: Record<Facing, number> = {
  down: 0,
  up: 1,
  left: 2,
  right: 3,
};
