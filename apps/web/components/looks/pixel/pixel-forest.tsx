"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

type RGB = [number, number, number];

const hex = (value: string): RGB => {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mix = (a: RGB, b: RGB, t: number): RGB => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];
const css = ([r, g, b]: RGB, alpha = 1) => `rgba(${r},${g},${b},${alpha})`;

const P = {
  skyTop: hex("#33496b"),
  skyMid: hex("#8297b6"),
  skyLow: hex("#f2c6a6"),
  sun: hex("#fff4dc"),
  star: hex("#fff3d6"),
  fog: hex("#eef0f4"),
  mountain: hex("#8fa2bd"),
  pines: [hex("#6fa287"), hex("#4b8d64"), hex("#2f7a4c"), hex("#1f6339")],
  snow: hex("#e4ecf2"),
  holly: hex("#258a43"),
  xmasTree: hex("#1f7a45"),
  gold: hex("#f6c445"),
  ground: hex("#2f6e43"),
  moss: hex("#3f8a4e"),
  mossLight: hex("#5fa85a"),
  rock: hex("#6a7a86"),
  rockLight: hex("#e9eef2"),
  water: hex("#6f9db3"),
  waterEdge: hex("#4c7a8f"),
  waterLight: hex("#d7eef5"),
  foam: hex("#ffffff"),
  bark: hex("#2e2117"),
  barkLight: hex("#4e3a28"),
  leaf: hex("#16452c"),
  leafLight: hex("#d9e3ea"),
  wood: hex("#6b4a2f"),
  woodDark: hex("#3b2a1e"),
  cream: hex("#f1e6c2"),
  amber: hex("#e5c07b"),
  flame: hex("#ffb347"),
  lavender: hex("#c8352e"),
  firefly: hex("#f6e27a"),
  ember: hex("#ff7a3a"),
  flameCore: hex("#fff1b8"),
  log: hex("#6e4a2c"),
  logDark: hex("#3e2817"),
  roof: hex("#4a3226"),

  window: hex("#ffcf7a"),
  fox: hex("#d9773a"),
  foxDark: hex("#9c4f24"),
  smoke: hex("#cbbfae"),
  bulbs: [
    hex("#e2423b"),
    hex("#3fae5a"),
    hex("#f6c445"),
    hex("#4a8fe0"),
    hex("#fff4dc"),
  ],
};

const TREE_TINTS = [
  hex("#3fa35e"),
  hex("#2a7466"),
  hex("#6a9a3e"),
  hex("#1f5c3a"),
];

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (v) => (v + 0.5) / 16,
);
const bayer = (x: number, y: number) => BAYER[(y & 3) * 4 + (x & 3)];

const hash2 = (x: number, y: number) => {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const snowy = (x: number, tier: number) => hash2(x, tier * 7 + 3) < 0.45;

function patchNoise(x: number, y: number) {
  const sx = x / 14;
  const sy = y / 6;
  const ix = Math.floor(sx);
  const iy = Math.floor(sy);
  const fx = sx - ix;
  const fy = sy - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const top = hash2(ix, iy) + (hash2(ix + 1, iy) - hash2(ix, iy)) * u;
  const bottom =
    hash2(ix, iy + 1) + (hash2(ix + 1, iy + 1) - hash2(ix, iy + 1)) * u;
  return top + (bottom - top) * v;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GLYPHS: Record<string, string> = {
  E: "111100110100111",
  X: "101101010101101",
  P: "110101110100100",
  L: "100100100100111",
  O: "111101101101111",
  R: "110101110101101",
  B: "110101110101110",
  U: "101101101101111",
  I: "111010010010111",
  D: "110101101101110",
  ">": "100010001010100",
  "<": "001010100010001",
  T: "111010010010010",
  C: "111100100100111",
  N: "101111111101101",
  H: "101101111101101",
  A: "010101111101101",
  G: "111100101101111",
};

interface Scene {
  W: number;
  H: number;
  margin: number;
  sky: HTMLCanvasElement;
  layers: { canvas: HTMLCanvasElement; depth: number }[];
  ground: HTMLCanvasElement;
  groundDepth: number;
  front: HTMLCanvasElement;
  frontDepth: number;
  fog: HTMLCanvasElement;
  river: { y: number; cx: number; hw: number }[];
  fall: { x: number; top: number; bottom: number };
  lanterns: { x: number; y: number; depth: number; size: number }[];
  stars: { x: number; y: number; phase: number }[];
  windows: { x: number; y: number; w: number; h: number }[];
  cabinDepth: number;
  chimney: { x: number; y: number };
  fire: { x: number; y: number };
  fox: { x: number; y: number };
  strings: { x: number; y: number; color: number }[][];
  smoke: { x: number; y: number; age: number; drift: number }[];
  embers: { x: number; y: number; vy: number; vx: number; life: number }[];
  fireflies: { x: number; y: number; phase: number; speed: number }[];
  flakes: { x: number; y: number; vy: number; phase: number; big: boolean }[];
  cabinLights: { x: number; y: number; color: number }[];
  treeStar: { x: number; y: number };
}

function makeCanvas(w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  return { canvas, ctx };
}

function pine(
  ctx: CanvasRenderingContext2D,
  x: number,
  base: number,
  h: number,
  color: RGB,
  light: RGB,
  width = 0.3,
) {
  const top = base - h;
  const w = Math.max(2, Math.round(h * width));
  const tier = Math.max(3, Math.round(h / 5));
  ctx.fillStyle = css(mix(color, P.bark, 0.4));
  ctx.fillRect(x, base - Math.round(h * 0.14), 1, Math.round(h * 0.14) + 1);
  for (let r = 0; r < h - Math.round(h * 0.1); r++) {
    const progress = r / h;
    const step = (r % tier) / tier;
    const half = Math.round(w * (0.15 + 0.85 * progress) * (0.5 + 0.5 * step));
    ctx.fillStyle = css(color);
    ctx.fillRect(x - half, top + r, half * 2 + 1, 1);
    const capRow = r % tier;
    if (half > 1 && capRow < 2 && snowy(x, Math.floor(r / tier))) {
      const span =
        capRow === 0 ? Math.ceil(half * 1.1) : Math.ceil(half * 0.45);
      ctx.fillStyle = css(light);
      for (let k = 0; k <= span; k++) {
        if (capRow === 1 && bayer(x + k, top + r) > 0.5) continue;
        ctx.fillRect(x - half + k, top + r, 1, 1);
      }
    }
    if (half > 0) {
      ctx.fillStyle = css(light);
      ctx.fillRect(x - half, top + r, 1, 1);
    }
  }
}

function plumpTree(
  ctx: CanvasRenderingContext2D,
  x: number,
  base: number,
  h: number,
  color: RGB,
  light: RGB,
  girth = 1.05,
  blobCount = 0,
) {
  const shade = mix(color, P.leaf, 0.35);
  const lit = mix(color, P.mossLight, 0.3);
  ctx.fillStyle = css(mix(color, P.bark, 0.55));
  ctx.fillRect(x, base - Math.round(h * 0.18), 1, Math.round(h * 0.18) + 1);
  const blobs = blobCount || 3 + (h > 30 ? 1 : 0);
  for (let i = 0; i < blobs; i++) {
    const t = i / blobs;
    const r = Math.max(2, Math.round(h * (0.24 - t * 0.12)));
    const cy = Math.round(base - h * 0.16 - r * 0.7 - t * h * 0.62);
    for (let dy = -r; dy <= r; dy++) {
      const span = Math.round(Math.sqrt(r * r - dy * dy) * girth);
      for (let dx = -span; dx <= span; dx++) {
        const px = x + dx;
        const py = cy + dy;
        const facing = (-dx - dy) / (r * 1.4);
        const tone =
          facing + (bayer(px, py) - 0.5) * 0.35 > 0.35
            ? lit
            : facing + (bayer(px, py) - 0.5) * 0.35 < -0.45
              ? shade
              : color;
        ctx.fillStyle = css(tone);
        ctx.fillRect(px, py, 1, 1);
      }
      if (dy <= -r + 1 && snowy(x + i, i)) {
        ctx.fillStyle = css(light);
        ctx.fillRect(
          x - Math.round(span * 0.7),
          cy + dy,
          Math.round(span * 1.2),
          1,
        );
      }
    }
  }
}

function text(
  ctx: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  color: RGB,
) {
  ctx.fillStyle = css(color);
  let cx = x;
  for (const ch of value) {
    const glyph = GLYPHS[ch];
    if (glyph) {
      for (let i = 0; i < 15; i++) {
        if (glyph[i] === "1")
          ctx.fillRect(cx + (i % 3), y + Math.floor(i / 3), 1, 1);
      }
    }
    cx += 4;
  }
}

function buildScene(
  W: number,
  H: number,
  seed: number,
  signpost: boolean,
): Scene {
  const rand = rng(seed);
  const margin = 16;
  const extra = Math.ceil(H * 0.3);
  const LW = W + margin * 2;
  const LH = H + extra;
  const horizon = Math.round(H * 0.52);

  const sky = makeCanvas(W, H);
  {
    const img = sky.ctx.createImageData(W, H);
    const levels = 10;
    const ramp = Array.from({ length: levels }, (_, i) => {
      const t = i / (levels - 1);
      return t < 0.55
        ? mix(P.skyTop, P.skyMid, t / 0.55)
        : mix(P.skyMid, P.skyLow, (t - 0.55) / 0.45);
    });
    for (let y = 0; y < H; y++) {
      const t = Math.min(1, Math.max(0, y / horizon) ** 1.4);
      for (let x = 0; x < W; x++) {
        const level = Math.min(
          levels - 1,
          Math.max(0, Math.floor(t * (levels - 1) + bayer(x, y))),
        );
        const c = ramp[level];
        const i = (y * W + x) * 4;
        img.data[i] = c[0];
        img.data[i + 1] = c[1];
        img.data[i + 2] = c[2];
        img.data[i + 3] = 255;
      }
    }
    sky.ctx.putImageData(img, 0, 0);
    const moonX = Math.round(W * 0.36);
    const moonY = Math.round(H * 0.19);
    const moonR = Math.max(5, Math.round(H * 0.045));
    for (let dy = -moonR * 3; dy <= moonR * 3; dy++) {
      for (let dx = -moonR * 3; dx <= moonR * 3; dx++) {
        const d = Math.hypot(dx, dy);
        const x = moonX + dx;
        const y = moonY + dy;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        if (d <= moonR) {
          const crater =
            Math.hypot(dx + moonR * 0.35, dy + moonR * 0.2) < moonR * 0.22 ||
            Math.hypot(dx - moonR * 0.3, dy - moonR * 0.35) < moonR * 0.16;
          sky.ctx.fillStyle = css(
            crater
              ? mix(P.sun, P.skyMid, 0.25)
              : d > moonR - 1.2
                ? mix(P.sun, P.skyMid, 0.15)
                : P.sun,
          );
          sky.ctx.fillRect(x, y, 1, 1);
        } else if (
          d < moonR * 2.2 &&
          bayer(x, y) < 0.22 * (1 - (d - moonR) / (moonR * 1.2))
        ) {
          sky.ctx.fillStyle = css(mix(P.skyMid, P.sun, 0.35));
          sky.ctx.fillRect(x, y, 1, 1);
        }
      }
    }
  }
  const stars: Scene["stars"] = Array.from(
    { length: Math.round(W / 7) },
    () => ({
      x: Math.round(rand() * W),
      y: Math.round(rand() * horizon * 0.45),
      phase: rand() * Math.PI * 2,
    }),
  );

  const layers: Scene["layers"] = [];

  const mountains = makeCanvas(LW, LH);
  for (const [k, baseY, amp, tint] of [
    [0, horizon - H * 0.1, H * 0.16, 0.55],
    [1, horizon - H * 0.02, H * 0.1, 0.3],
  ] as const) {
    const pts: number[] = [];
    const n = 9;
    for (let i = 0; i <= n; i++) pts.push(baseY - rand() * amp);
    const color = mix(P.mountain, P.skyLow, tint);
    mountains.ctx.fillStyle = css(color);
    for (let x = 0; x < LW; x++) {
      const f = (x / LW) * n;
      const i = Math.floor(f);
      const t = f - i;
      const s = t * t * (3 - 2 * t);
      const y = Math.round(pts[i] + (pts[Math.min(n, i + 1)] - pts[i]) * s);
      mountains.ctx.fillRect(x, y, 1, LH - y);
      mountains.ctx.fillStyle = css(mix(P.snow, color, tint * 0.6));
      mountains.ctx.fillRect(
        x,
        y,
        1,
        (k === 0 ? 5 : 3) + (x % 7 === 0 ? 2 : 0),
      );
      mountains.ctx.fillStyle = css(color);
      if (k === 0 && bayer(x, y) < 0.5) {
        mountains.ctx.fillStyle = css(mix(color, P.cream, 0.18));
        mountains.ctx.fillRect(x, y, 1, 1);
        mountains.ctx.fillStyle = css(color);
      }
    }
  }
  layers.push({ canvas: mountains.canvas, depth: 0.05 });

  const cabinWindows: Scene["windows"] = [];
  const cabinLights: Scene["cabinLights"] = [];
  const treeStar = { x: 0, y: 0 };
  const cabinChimney = { x: 0, y: 0 };
  const rows = [
    { base: 0.56, h: [0.14, 0.24], count: 70, depth: 0.12, fog: 0.5 },
    { base: 0.61, h: [0.18, 0.3], count: 46, depth: 0.22, fog: 0.32 },
    { base: 0.67, h: [0.24, 0.38], count: 30, depth: 0.36, fog: 0.16 },
    { base: 0.73, h: [0.3, 0.5], count: 18, depth: 0.5, fog: 0 },
  ];
  rows.forEach((row, index) => {
    const layer = makeCanvas(LW, LH);
    const color = mix(P.pines[index], P.fog, row.fog);
    const light = mix(P.snow, P.fog, row.fog);
    const base = Math.round(H * row.base);
    layer.ctx.fillStyle = css(color);
    layer.ctx.fillRect(0, base, LW, LH - base);
    const centerGap = index >= 2 ? 0.55 : 0.2;
    let placed = 0;
    let guard = 0;
    while (placed < row.count && guard++ < row.count * 20) {
      const x = Math.round(rand() * LW);
      const fromCenter = Math.abs(x / LW - 0.5) * 2;
      if (rand() < centerGap * (1 - fromCenter)) continue;
      const h = Math.round(H * (row.h[0] + rand() * (row.h[1] - row.h[0])));
      const variant =
        TREE_TINTS[Math.floor(rand() * TREE_TINTS.length)] ?? color;
      const tinted = mix(
        color,
        mix(variant, P.fog, row.fog),
        0.25 + rand() * 0.35,
      );
      const y = base + Math.round(rand() * 3);
      const kind = rand();
      if (kind < 0.28) {
        plumpTree(
          layer.ctx,
          x,
          y,
          Math.round(h * (0.75 + rand() * 0.2)),
          tinted,
          light,
          0.85 + rand() * 0.5,
        );
      } else if (kind < 0.45) {
        plumpTree(
          layer.ctx,
          x,
          y,
          Math.round(h * 0.5),
          tinted,
          light,
          1.2 + rand() * 0.3,
          2,
        );
      } else {
        pine(layer.ctx, x, y, h, tinted, light, 0.2 + rand() * 0.2);
      }
      placed++;
    }
    if (index === 3) {
      const g = layer.ctx;
      const cw = Math.max(26, Math.round(W * 0.085));
      const ch = Math.round(cw * 0.55);
      const cx = Math.round(LW * 0.65);
      const top = base - ch;
      for (let r = 0; r < ch; r++) {
        g.fillStyle = css(r % 3 === 2 ? P.logDark : P.log);
        g.fillRect(cx - cw / 2, top + r, cw, 1);
      }
      const roofH = Math.round(cw * 0.42);
      for (let r = 0; r < roofH; r++) {
        const half = Math.round((r / roofH) * (cw / 2 + 4));
        g.fillStyle = css(r < 3 || r === roofH - 1 ? P.snow : P.roof);
        g.fillRect(cx - half, top - roofH + r, half * 2 + 1, 1);
      }
      const chimneyX = cx + Math.round(cw * 0.22);
      g.fillStyle = css(P.rock);
      g.fillRect(chimneyX, top - roofH + 2, 4, Math.round(roofH * 0.7));
      g.fillStyle = css(P.rockLight);
      g.fillRect(chimneyX, top - roofH + 2, 4, 1);
      g.fillStyle = css(P.logDark);
      g.fillRect(cx - 3, base - Math.round(ch * 0.7), 6, Math.round(ch * 0.7));
      for (const wx of [
        cx - Math.round(cw * 0.32),
        cx + Math.round(cw * 0.18),
      ]) {
        const ww = Math.max(5, Math.round(cw * 0.16));
        const wh = Math.max(4, Math.round(ch * 0.32));
        const wy = top + Math.round(ch * 0.28);
        g.fillStyle = css(P.logDark);
        g.fillRect(wx - 1, wy - 1, ww + 2, wh + 2);
        g.fillStyle = css(P.window);
        g.fillRect(wx, wy, ww, wh);
        g.fillStyle = css(P.logDark);
        g.fillRect(wx + Math.floor(ww / 2), wy, 1, wh);
        cabinWindows.push({ x: wx, y: wy, w: ww, h: wh });
      }
      cabinChimney.x = chimneyX + 2;
      cabinChimney.y = top - roofH + 1;
      for (let x = -cw / 2 - 3; x <= cw / 2 + 3; x += 3) {
        cabinLights.push({
          x: Math.round(cx + x),
          y: top,
          color: cabinLights.length % P.bulbs.length,
        });
      }
      const tx = cx + Math.round(cw / 2) + 14;
      const th = ch + roofH + 4;
      pine(g, tx, base, th, P.xmasTree, P.snow);
      for (let i = 0; i < 16; i++) {
        const t = 0.15 + (i / 15) * 0.78;
        const half = Math.max(1, Math.round(th * 0.3 * t * 0.8));
        cabinLights.push({
          x: tx + (i % 2 === 0 ? -half : half),
          y: base - th + Math.round(t * th * 0.9),
          color: (i * 2) % P.bulbs.length,
        });
      }
      treeStar.x = tx;
      treeStar.y = base - th - 1;
    }
    layers.push({ canvas: layer.canvas, depth: row.depth });
  });

  const groundTop = Math.round(H * 0.72);
  const fireAt = { x: 0, y: 0 };
  const foxAt = { x: 0, y: 0 };
  const stakeLights: Scene["lanterns"] = [];
  const ground = makeCanvas(LW, LH);
  const river: Scene["river"] = [];
  {
    const g = ground.ctx;
    g.fillStyle = css(P.ground);
    g.fillRect(0, groundTop, LW, LH - groundTop);
    const shadowDepth = Math.round(H * 0.06);
    for (let y = groundTop; y < groundTop + shadowDepth; y++) {
      const t = (y - groundTop) / shadowDepth;
      for (let x = 0; x < LW; x++) {
        if (bayer(x, y) < 1 - t) {
          g.fillStyle = css(mix(P.ground, P.leaf, 0.45));
          g.fillRect(x, y, 1, 1);
        }
      }
    }
    for (let y = groundTop; y < LH; y++) {
      for (let x = 0; x < LW; x++) {
        const n = patchNoise(x * 1.7 + 40, y * 1.7);
        if (n > 0.62 && bayer(x, y) < 0.5) {
          g.fillStyle = css(P.moss);
          g.fillRect(x, y, 1, 1);
        } else if (n < 0.3 && bayer(x, y) < 0.4) {
          g.fillStyle = css(mix(P.ground, P.leaf, 0.3));
          g.fillRect(x, y, 1, 1);
        }
      }
    }
    for (let i = 0; i < LW * 0.9; i++) {
      const x = Math.round(rand() * LW);
      const y = groundTop + 3 + Math.round(rand() * (LH - groundTop));
      const blades = 2 + Math.floor(rand() * 2);
      for (let b = 0; b < blades; b++) {
        const bh = 1 + Math.floor(rand() * 3);
        g.fillStyle = css(mix(P.ground, P.leaf, 0.35));
        g.fillRect(x + b, y - bh + 1, 1, bh);
        g.fillStyle = css(P.mossLight);
        g.fillRect(x + b, y - bh, 1, 1);
      }
    }
    for (let y = groundTop; y < LH; y++) {
      for (let x = 0; x < LW; x++) {
        const n = patchNoise(x, y) + (bayer(x, y) - 0.5) * 0.08;
        if (n < 0.5) continue;
        g.fillStyle = css(n < 0.54 ? P.leafLight : P.snow);
        g.fillRect(x, y, 1, 1);
      }
    }
    const startX = LW * 0.42;
    for (let y = groundTop; y < LH; y++) {
      const t = (y - groundTop) / (LH - groundTop);
      const cx = startX + (LW * 0.5 - startX) * t + Math.sin(y * 0.09) * 3 * t;
      const hw = 2 + t * W * 0.2;
      river.push({ y, cx, hw });
      g.fillStyle = css(P.waterEdge);
      g.fillRect(Math.round(cx - hw - 1), y, Math.round(hw * 2 + 2), 1);
      g.fillStyle = css(P.water);
      g.fillRect(Math.round(cx - hw), y, Math.round(hw * 2), 1);
    }
    const rock = (x: number, y: number, r: number) => {
      for (let dy = -r; dy <= r; dy++) {
        const span = Math.round(Math.sqrt(r * r - dy * dy) * 1.5);
        g.fillStyle = css(dy < -r / 3 ? P.rockLight : P.rock);
        g.fillRect(Math.round(x - span), Math.round(y + dy), span * 2, 1);
      }
      g.fillStyle = css(P.mossLight);
      g.fillRect(Math.round(x - r), Math.round(y - r), Math.max(1, r), 1);
    };
    for (const row of river.filter((_, i) => i % 6 === 3)) {
      const t = (row.y - groundTop) / (LH - groundTop);
      const r = 1 + Math.round(t * 4 + rand() * 2);
      rock(row.cx - row.hw - r, row.y, r);
      rock(row.cx + row.hw + r, row.y + 2, r);
    }
    rock(startX - 6, groundTop - 1, 3);
    rock(startX + 7, groundTop, 3);
    const fx = Math.round(LW * 0.24);
    const fy = Math.round(H * 0.85);
    g.fillStyle = css(P.rock);
    for (let k = -4; k <= 4; k++)
      g.fillRect(fx + k * 2, fy + 1 + (Math.abs(k) > 3 ? -1 : 0), 2, 1);
    g.fillStyle = css(P.logDark);
    g.fillRect(fx - 6, fy, 12, 2);
    g.fillStyle = css(P.log);
    g.fillRect(fx - 5, fy - 1, 10, 1);
    fireAt.x = fx;
    fireAt.y = fy - 1;
    foxAt.x = fx + 12;
    foxAt.y = fy + 1;
    for (const t of [0.18, 0.45]) {
      const row = river[Math.round(t * (river.length - 1))];
      if (!row) continue;
      for (const side of [-1, 1]) {
        const lx = Math.round(row.cx + side * (row.hw + 5));
        g.fillStyle = css(P.woodDark);
        g.fillRect(lx, row.y - 6, 1, 7);
        g.fillStyle = css(P.amber);
        g.fillRect(lx - 1, row.y - 9, 3, 3);
        stakeLights.push({ x: lx, y: row.y - 8, depth: 0.62, size: 0.6 });
      }
    }
  }
  const fall = {
    x: Math.round(LW * 0.42) - 2,
    top: groundTop - Math.round(H * 0.07),
    bottom: groundTop + 2,
  };
  ground.ctx.fillStyle = css(P.rock);
  ground.ctx.fillRect(fall.x - 6, fall.top - 2, 17, 3);
  ground.ctx.fillStyle = css(P.mossLight);
  ground.ctx.fillRect(fall.x - 6, fall.top - 3, 17, 1);
  ground.ctx.fillStyle = css(P.rock);
  ground.ctx.fillRect(fall.x - 6, fall.top, 6, fall.bottom - fall.top);
  ground.ctx.fillRect(fall.x + 5, fall.top, 6, fall.bottom - fall.top);

  const front = makeCanvas(LW, LH);
  const lanterns: Scene["lanterns"] = [];
  {
    const f = front.ctx;
    const trunk = (x0: number, width: number) => {
      for (let x = 0; x < width; x++) {
        const shade = x < width * 0.3 ? P.barkLight : P.bark;
        f.fillStyle = css(shade);
        f.fillRect(x0 + x, 0, 1, LH);
      }
      for (let i = 0; i < LH / 3; i++) {
        f.fillStyle = css(rand() < 0.5 ? P.bark : mix(P.bark, P.leaf, 0.5));
        f.fillRect(
          x0 + Math.round(rand() * width),
          Math.round(rand() * LH),
          1,
          2 + Math.round(rand() * 4),
        );
      }
      const rootY = Math.round(H * 0.86);
      for (let y = rootY; y < LH; y++) {
        const spread = Math.round((y - rootY) * 0.6);
        f.fillStyle = css(P.bark);
        f.fillRect(x0 - spread, y, width + spread * 2, 1);
      }
    };
    trunk(margin - 6, Math.round(W * 0.07));
    trunk(margin + Math.round(W * 0.94), Math.round(W * 0.07));

    const clump = (cx: number, cy: number, r: number) => {
      for (let dy = -r; dy <= r; dy++) {
        const span = Math.round(Math.sqrt(r * r - dy * dy));
        f.fillStyle = css(P.leaf);
        f.fillRect(cx - span, cy + dy, span * 2 + 1, 1);
        if (dy < 0 && rand() < 0.6) {
          f.fillStyle = css(P.leafLight);
          f.fillRect(
            cx - span + 1,
            cy + dy,
            Math.max(1, Math.round(span * 0.5)),
            1,
          );
        }
      }
    };
    for (let i = 0; i < 26; i++) {
      const side = i % 2 === 0;
      const x = side
        ? Math.round(rand() * W * 0.22)
        : margin * 2 + Math.round(W * (0.78 + rand() * 0.22));
      clump(x, Math.round(rand() * H * 0.12) - 4, 5 + Math.round(rand() * 8));
    }

    const branchY = Math.round(H * 0.2);
    f.fillStyle = css(P.bark);
    f.fillRect(margin, branchY, Math.round(W * 0.12), 2);
    const lx = margin + Math.round(W * 0.11);
    f.fillStyle = css(P.woodDark);
    f.fillRect(lx, branchY + 2, 1, 6);
    const lantern = (x: number, y: number) => {
      f.fillStyle = css(P.woodDark);
      f.fillRect(x - 2, y, 5, 1);
      f.fillRect(x - 3, y + 1, 7, 1);
      f.fillRect(x - 2, y + 7, 5, 1);
      f.fillStyle = css(P.amber);
      f.fillRect(x - 2, y + 2, 5, 5);
      f.fillStyle = css(P.flame);
      f.fillRect(x - 1, y + 3, 3, 3);
      f.fillStyle = css(P.cream);
      f.fillRect(x, y + 4, 1, 1);
      f.fillStyle = css(P.woodDark);
      f.fillRect(x - 2, y + 2, 1, 5);
      f.fillRect(x + 2, y + 2, 1, 5);
      lanterns.push({ x, y: y + 4, depth: 0.9, size: 1 });
    };
    lantern(lx, branchY + 8);

    if (signpost) {
      const postX = margin + Math.round(W * 0.845);
      const postTop = Math.round(H * 0.6);
      const postBottom = Math.round(H * 0.82);
      f.fillStyle = css(P.woodDark);
      f.fillRect(postX, postTop, 2, postBottom - postTop);
      const plank = (y: number, word: string, dir: 1 | -1) => {
        const w = word.length * 4 + 6;
        const left = Math.round(postX - w / 2 + dir * 3);
        const tip = dir === 1 ? left + w : left - 1;
        f.fillStyle = css(P.woodDark);
        f.fillRect(left - 1, y - 1, w + 2, 9);
        f.fillStyle = css(P.wood);
        f.fillRect(left, y, w, 7);
        f.fillRect(tip, y + 1, 1, 5);
        f.fillRect(tip + dir, y + 2, 1, 3);
        text(f, word, left + 2, y + 1, P.cream);
      };
      plank(postTop + 2, "<PORTO", -1);
      plank(postTop + 12, "COPENHAGEN>", 1);
    }

    const poleX = margin + Math.round(W * 0.79);
    const poleTop = Math.round(H * 0.7);
    f.fillStyle = css(P.woodDark);
    f.fillRect(poleX, poleTop, 1, Math.round(H * 0.14));
    lantern(poleX, poleTop - 8);

    const fern = (x: number, y: number, size: number, flip: number) => {
      for (let k = 0; k < 5; k++) {
        const angle = -Math.PI / 2 + (k - 2) * 0.45 * flip;
        for (let s = 0; s < size; s++) {
          const bend = (s / size) ** 2 * 0.9 * flip * Math.sign(k - 2 || 1);
          const px = Math.round(x + Math.cos(angle + bend) * s);
          const py = Math.round(y + Math.sin(angle + bend) * s);
          f.fillStyle = css(s % 3 === 0 ? P.snow : P.holly);
          f.fillRect(px, py, 1, 1);
          if (s % 2 === 0 && s > 1) f.fillRect(px - 1, py + 1, 3, 1);
        }
      }
    };
    for (let i = 0; i < 8; i++) {
      const left = i < 4;
      const x = left
        ? margin + Math.round(W * (0.04 + rand() * 0.16))
        : margin + Math.round(W * (0.74 + rand() * 0.2));
      fern(
        x,
        H - Math.round(rand() * H * 0.04),
        8 + Math.round(rand() * 8),
        left ? 1 : -1,
      );
    }
    for (let i = 0; i < 22; i++) {
      const left = i % 3 === 0;
      const x = left
        ? margin + Math.round(W * (0.1 + rand() * 0.1))
        : margin + Math.round(W * (0.72 + rand() * 0.22));
      const top = H - 6 - Math.round(rand() * H * 0.08);
      f.fillStyle = css(P.holly);
      f.fillRect(x, top, 1, H - top + extra);
      f.fillStyle = css(P.lavender);
      for (let k = 0; k < 4; k++)
        f.fillRect(x - (k % 2), top + k * 2 - 4, 2, 1);
    }
    for (let i = 0; i < 10; i++) {
      const x = margin + Math.round(rand() * LW);
      if (Math.abs(x / LW - 0.5) < 0.18) continue;
      const r = 2 + Math.round(rand() * 3);
      for (let dy = -r; dy <= 0; dy++) {
        const span = Math.round(Math.sqrt(r * r - dy * dy) * 1.6);
        f.fillStyle = css(dy < -r / 2 ? P.mossLight : P.rock);
        f.fillRect(x - span, H - 2 + dy, span * 2, 1);
      }
    }
    f.fillStyle = css(P.ground);
    f.fillRect(0, H, LW, extra);
  }

  const strings: Scene["strings"] = [];
  const drape = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    sag: number,
  ) => {
    const bulbs: Scene["strings"][number] = [];
    const n = Math.max(6, Math.round(Math.abs(x1 - x0) / 5));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      bulbs.push({
        x: Math.round(x0 + (x1 - x0) * t),
        y: Math.round(y0 + (y1 - y0) * t + Math.sin(t * Math.PI) * sag),
        color: i % P.bulbs.length,
      });
    }
    strings.push(bulbs);
  };
  drape(
    margin + Math.round(W * 0.07),
    Math.round(H * 0.14),
    margin + Math.round(W * 0.36),
    Math.round(H * 0.04),
    H * 0.05,
  );
  drape(
    margin + Math.round(W * 0.64),
    Math.round(H * 0.04),
    margin + Math.round(W * 0.94),
    Math.round(H * 0.15),
    H * 0.05,
  );

  const fogCanvas = makeCanvas(LW * 2, Math.round(H * 0.12));
  {
    const fh = fogCanvas.canvas.height;
    const fctx = fogCanvas.ctx;
    fctx.fillStyle = css(P.fog);
    for (let y = 0; y < fh; y++) {
      const density = Math.sin((y / fh) * Math.PI) * 0.8;
      for (let x = 0; x < LW * 2; x++) {
        const wave = 0.5 + 0.5 * Math.sin(x * 0.03 + Math.sin(x * 0.011) * 3);
        if (bayer(x, y) < density * wave) fctx.fillRect(x, y, 1, 1);
      }
    }
  }

  const fireflies = Array.from({ length: Math.round(W / 14) }, () => ({
    x: rand() * W,
    y: H * (0.45 + rand() * 0.45),
    phase: rand() * Math.PI * 2,
    speed: 0.4 + rand() * 0.8,
  }));
  const flakes = Array.from({ length: Math.round(W / 2.5) }, () => ({
    x: rand() * W,
    y: rand() * H,
    vy: 5 + rand() * 9,
    phase: rand() * Math.PI * 2,
    big: rand() < 0.18,
  }));

  return {
    W,
    H,
    margin,
    sky: sky.canvas,
    layers,
    ground: ground.canvas,
    groundDepth: 0.62,
    front: front.canvas,
    frontDepth: 0.9,
    fog: fogCanvas.canvas,
    river,
    fall,
    lanterns: [...lanterns, ...stakeLights],
    fireflies,
    flakes,
    cabinLights,
    treeStar,
    stars,
    windows: cabinWindows,
    cabinDepth: 0.5,
    chimney: cabinChimney,
    fire: fireAt,
    fox: foxAt,
    strings,
    smoke: [],
    embers: [],
  };
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  s: Scene,
  t: number,
  scroll: number,
  dt: number,
) {
  const { W, H, margin } = s;
  const off = (depth: number) => ({
    x: -margin,
    y: Math.round(-scroll * depth * H * 0.28),
  });

  ctx.drawImage(s.sky, 0, 0);
  for (const star of s.stars) {
    const twinkle = 0.5 + 0.5 * Math.sin(t * 1.7 + star.phase);
    if (twinkle < 0.2) continue;
    ctx.fillStyle = css(P.star, 0.35 + twinkle * 0.6);
    ctx.fillRect(star.x, star.y, 1, 1);
    if (twinkle > 0.93) {
      ctx.fillStyle = css(P.star, 0.35);
      ctx.fillRect(star.x - 1, star.y, 3, 1);
      ctx.fillRect(star.x, star.y - 1, 1, 3);
    }
  }
  s.layers.forEach((layer, index) => {
    const o = off(layer.depth);
    ctx.drawImage(layer.canvas, o.x, o.y);
    if (layer.depth === s.cabinDepth) {
      const glow = 0.85 + 0.15 * Math.sin(t * 5.3) * Math.sin(t * 2.1);
      ctx.globalCompositeOperation = "lighter";
      for (const w of s.windows) {
        ctx.fillStyle = css(P.window, 0.18 * glow);
        ctx.fillRect(w.x + o.x - 2, w.y + o.y - 2, w.w + 4, w.h + 4);
        ctx.fillStyle = css(P.window, 0.1 * glow);
        ctx.fillRect(w.x + o.x - 1, w.y + o.y + w.h + 2, w.w + 2, 3);
      }
      ctx.globalCompositeOperation = "source-over";
      if (dt > 0 && Math.random() < dt * 4) {
        s.smoke.push({
          x: s.chimney.x,
          y: s.chimney.y,
          age: 0,
          drift: 0.6 + Math.random() * 0.8,
        });
      }
      for (const puff of s.smoke) {
        puff.age += dt;
        puff.y -= dt * 7;
        puff.x += dt * puff.drift * 4 + Math.sin(puff.age * 2) * dt * 2;
      }
      s.smoke = s.smoke.filter((puff) => puff.age < 4.5);
      s.cabinLights.forEach((bulb, index) => {
        const on = 0.5 + 0.5 * Math.sin(t * 2.6 + index * 1.3);
        const color = P.bulbs[bulb.color] ?? P.gold;
        ctx.fillStyle = css(color, 0.55 + on * 0.45);
        ctx.fillRect(bulb.x + o.x, bulb.y + o.y, 1, 1);
        if (on > 0.7) {
          ctx.globalCompositeOperation = "lighter";
          ctx.fillStyle = css(color, 0.18);
          ctx.fillRect(bulb.x + o.x - 1, bulb.y + o.y - 1, 3, 3);
          ctx.globalCompositeOperation = "source-over";
        }
      });
      {
        const sx = s.treeStar.x + o.x;
        const sy = s.treeStar.y + o.y;
        const shine = 0.7 + 0.3 * Math.sin(t * 3);
        ctx.fillStyle = css(P.gold, shine);
        ctx.fillRect(sx - 1, sy, 3, 1);
        ctx.fillRect(sx, sy - 1, 1, 3);
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = css(P.gold, 0.15 * shine);
        ctx.fillRect(sx - 3, sy - 3, 7, 7);
        ctx.globalCompositeOperation = "source-over";
      }
      for (const puff of s.smoke) {
        const size = 1 + Math.floor(puff.age * 0.9);
        ctx.fillStyle = css(P.smoke, Math.max(0, 0.55 - puff.age * 0.12));
        ctx.fillRect(
          Math.round(puff.x) + o.x - (size >> 1),
          Math.round(puff.y) + o.y,
          size,
          size,
        );
      }
    }
    if (index === 1 || index === 3) {
      const fy = Math.round(H * (index === 1 ? 0.46 : 0.55)) + o.y;
      const drift = ((t * (index === 1 ? 2 : 3.5)) % s.fog.width) / 2;
      ctx.globalAlpha = index === 1 ? 0.55 : 0.35;
      ctx.drawImage(s.fog, Math.round(-drift) + o.x, fy);
      ctx.globalAlpha = 1;
    }
  });

  const g = off(s.groundDepth);
  ctx.drawImage(s.ground, g.x, g.y);
  const tick = Math.floor(t * 6);
  for (const row of s.river) {
    const y = row.y + g.y;
    if (y < 0 || y >= H) continue;
    const x0 = Math.ceil(row.cx - row.hw + 1);
    const x1 = Math.floor(row.cx + row.hw - 1);
    for (let x = x0; x <= x1; x++) {
      const a = (x * 7 + row.y * 13 + tick) % 23;
      const b = (x * 5 + row.y * 11 - Math.floor(t * 4)) % 41;
      if (a === 0 || a === 1) {
        ctx.fillStyle = css(P.waterLight);
        ctx.fillRect(x + g.x, y, a === 0 ? 2 : 1, 1);
      } else if (b === 0) {
        ctx.fillStyle = css(P.foam);
        ctx.fillRect(x + g.x, y, 1, 1);
      }
    }
  }
  for (let y = s.fall.top; y < s.fall.bottom; y++) {
    for (let x = 0; x < 5; x++) {
      const phase = (y - Math.floor(t * 18) + x * 3) % 6;
      ctx.fillStyle = css(phase < 2 ? P.foam : P.waterLight);
      ctx.fillRect(s.fall.x + x + g.x, y + g.y, 1, 1);
    }
  }
  {
    const fx = s.fire.x + g.x;
    const fy = s.fire.y + g.y;
    ctx.globalCompositeOperation = "lighter";
    const pulse = 0.8 + 0.2 * Math.sin(t * 11) * Math.sin(t * 4.3);
    for (const [r, a] of [
      [22, 0.05],
      [14, 0.07],
      [8, 0.1],
    ] as const) {
      ctx.fillStyle = css(P.flame, a * pulse);
      for (let dy = -r; dy <= r; dy++) {
        const span = Math.round(Math.sqrt(r * r - dy * dy) * 1.3);
        ctx.fillRect(fx - span, fy + Math.round(dy * 0.6), span * 2 + 1, 1);
      }
    }
    ctx.globalCompositeOperation = "source-over";
    const frame = Math.floor(t * 9);
    for (let col = -3; col <= 3; col++) {
      const h = Math.max(1, 7 - Math.abs(col) * 2 + ((frame + col * 7) % 3));
      for (let k = 0; k < h; k++) {
        const heat = k / h;
        ctx.fillStyle = css(
          heat < 0.35 ? P.flameCore : heat < 0.7 ? P.flame : P.ember,
        );
        ctx.fillRect(fx + col, fy - k, 1, 1);
      }
    }
    if (dt > 0 && Math.random() < dt * 6) {
      s.embers.push({
        x: s.fire.x + (Math.random() - 0.5) * 4,
        y: s.fire.y - 5,
        vy: 8 + Math.random() * 8,
        vx: (Math.random() - 0.5) * 4,
        life: 0,
      });
    }
    for (const e of s.embers) {
      e.life += dt;
      e.y -= e.vy * dt;
      e.x += e.vx * dt + Math.sin(e.life * 6) * dt * 3;
    }
    s.embers = s.embers.filter((e) => e.life < 1.8);
    for (const e of s.embers) {
      ctx.fillStyle = css(e.life < 0.9 ? P.flame : P.ember, 1 - e.life / 1.8);
      ctx.fillRect(Math.round(e.x) + g.x, Math.round(e.y) + g.y, 1, 1);
    }
    const breath = Math.sin(t * 1.6) > 0.3 ? 1 : 0;
    const ox = s.fox.x + g.x;
    const oy = s.fox.y + g.y;
    ctx.fillStyle = css(P.foxDark);
    ctx.fillRect(ox - 1, oy - 1, 11, 1);
    ctx.fillStyle = css(P.fox);
    ctx.fillRect(ox, oy - 3 - breath, 9, 2 + breath);
    ctx.fillRect(ox - 2, oy - 2, 3, 2);
    ctx.fillStyle = css(P.cream);
    ctx.fillRect(ox - 3, oy - 1, 2, 1);
    ctx.fillStyle = css(P.fox);
    ctx.fillRect(ox + 8, oy - 5 - breath, 3, 3);
    ctx.fillRect(ox + 8, oy - 6 - breath, 1, 1);
    ctx.fillRect(ox + 10, oy - 6 - breath, 1, 1);
    ctx.fillStyle = css(P.foxDark);
    ctx.fillRect(ox + 9, oy - 4 - breath, 1, 1);
  }
  ctx.fillStyle = css(P.foam);
  for (let i = 0; i < 6; i++) {
    const sx = s.fall.x - 2 + ((i * 37 + tick * 13) % 10);
    const sy = s.fall.bottom - ((i * 17 + tick * 7) % 3);
    ctx.fillRect(sx + g.x, sy + g.y, 1, 1);
  }

  const m = off(0.45);
  for (const fly of s.fireflies) {
    fly.x += Math.cos(t * fly.speed + fly.phase) * dt * 3;
    fly.y += Math.sin(t * fly.speed * 1.3 + fly.phase) * dt * 2;
    if (fly.x < 0) fly.x += W;
    if (fly.x >= W) fly.x -= W;
    const glow = 0.5 + 0.5 * Math.sin(t * 2.4 * fly.speed + fly.phase);
    if (glow < 0.25) continue;
    const x = Math.round(fly.x) + m.x + margin;
    const y = Math.round(fly.y) + m.y;
    ctx.fillStyle = css(P.firefly, glow);
    ctx.fillRect(x, y, 1, 1);
    if (glow > 0.8) {
      ctx.fillStyle = css(P.firefly, 0.3);
      ctx.fillRect(x - 1, y, 3, 1);
      ctx.fillRect(x, y - 1, 1, 3);
    }
  }

  const f = off(s.frontDepth);
  ctx.drawImage(s.front, f.x, f.y);

  for (const bulbs of s.strings) {
    ctx.fillStyle = css(P.woodDark);
    for (let i = 0; i < bulbs.length - 1; i++) {
      const a = bulbs[i];
      const b = bulbs[i + 1];
      if (!a || !b) continue;
      const steps = Math.max(1, Math.abs(b.x - a.x));
      for (let k = 0; k < steps; k++) {
        ctx.fillRect(
          Math.round(a.x + ((b.x - a.x) * k) / steps) + f.x - margin,
          Math.round(a.y + ((b.y - a.y) * k) / steps) + f.y - 1,
          1,
          1,
        );
      }
    }
    bulbs.forEach((bulb, index) => {
      const on = 0.55 + 0.45 * Math.sin(t * 2.2 + index * 1.7);
      const color = P.bulbs[bulb.color] ?? P.amber;
      const x = bulb.x + f.x - margin;
      const y = bulb.y + f.y;
      ctx.fillStyle = css(color, 0.6 + on * 0.4);
      ctx.fillRect(x, y, 1, 2);
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = css(color, 0.12 * on);
      ctx.fillRect(x - 2, y - 1, 5, 5);
      ctx.globalCompositeOperation = "source-over";
    });
  }

  ctx.globalCompositeOperation = "lighter";
  s.lanterns.forEach((lamp, index) => {
    const flicker =
      0.75 +
      0.15 * Math.sin(t * 9 + index * 2) +
      0.1 * Math.sin(t * 23 + index * 5);
    const o = off(lamp.depth);
    const cx = lamp.x + o.x;
    const cy = lamp.y + o.y;
    for (const [r, a] of [
      [Math.round(16 * lamp.size), 0.05],
      [Math.round(10 * lamp.size), 0.07],
      [Math.round(6 * lamp.size), 0.1],
    ] as const) {
      ctx.fillStyle = css(P.amber, a * flicker);
      for (let dy = -r; dy <= r; dy++) {
        const span = Math.round(Math.sqrt(r * r - dy * dy));
        ctx.fillRect(cx - span, cy + dy, span * 2 + 1, 1);
      }
    }
  });
  ctx.globalCompositeOperation = "source-over";

  for (const flake of s.flakes) {
    flake.y += flake.vy * dt * (flake.big ? 1.3 : 1);
    flake.x += Math.sin(t * 0.9 + flake.phase) * dt * 5;
    if (flake.y > H) {
      flake.y = -2;
      flake.x = Math.random() * W;
    }
    ctx.fillStyle = css(P.snow, flake.big ? 0.95 : 0.75);
    ctx.fillRect(
      Math.round(flake.x),
      Math.round(flake.y),
      flake.big ? 2 : 1,
      flake.big ? 2 : 1,
    );
  }
}

export function PixelForest({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let scene: Scene | null = null;
    let buffer: CanvasRenderingContext2D | null = null;
    let scale = 2;
    let frame = 0;
    let last = 0;
    let visible = true;

    const present = () => {
      if (!buffer) return;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        buffer.canvas,
        0,
        0,
        buffer.canvas.width * scale,
        buffer.canvas.height * scale,
      );
    };

    const scrollProgress = () => {
      const rect = host.getBoundingClientRect();
      return Math.min(1, Math.max(0, -rect.top / Math.max(1, rect.height)));
    };

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = host.clientWidth;
      const ch = host.clientHeight;
      if (!cw || !ch) return;
      scale = Math.max(2, Math.round((cw * dpr) / 360));
      const W = Math.ceil((cw * dpr) / scale);
      const H = Math.ceil((ch * dpr) / scale);
      canvas.width = W * scale;
      canvas.height = H * scale;
      canvas.style.width = `${(W * scale) / dpr}px`;
      canvas.style.height = `${(H * scale) / dpr}px`;
      const made = makeCanvas(W, H);
      buffer = made.ctx;
      scene = buildScene(W, H, 2408, cw >= 640);
      drawFrame(buffer, scene, 0, still ? 0 : scrollProgress(), 0);
      present();
    };

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      if (!visible || document.hidden || !scene || !buffer) return;
      if (now - last < 1000 / 30) return;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      drawFrame(buffer, scene, now / 1000, scrollProgress(), dt);
      present();
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resize();

    if (still) return () => resizeObserver.disconnect();

    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    });
    intersection.observe(host);
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      intersection.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className={cn(
        "pointer-events-none absolute left-0 top-0 [image-rendering:pixelated]",
        className,
      )}
    />
  );
}
