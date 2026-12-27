import type { TemplateId } from "@/lib/templates";

/** The seven covers: each an exact figure, computed where it is drawn. */
type Draw = (
  pen: CanvasRenderingContext2D,
  size: number,
  colours: readonly string[],
) => void;

interface Tile {
  d: number;
  p: [number, number][];
}
let tiling: Promise<Tile[]> | null = null;
function loadTiling(): Promise<Tile[]> {
  tiling ??= fetch("/figures/tiling.json").then((response) => response.json());
  return tiling;
}

type Point = [number, number];

/** Penrose's rhombs, by dividing a wheel of ten triangles five times. */
const penrose: Draw = (pen, size, [line = "", dark = "", light = ""]) => {
  const golden = (1 + Math.sqrt(5)) / 2;
  const radius = size * 0.95;
  type Triangle = [number, Point, Point, Point];
  let triangles: Triangle[] = [];
  for (let i = 0; i < 10; i += 1) {
    const at = (step: number): Point => [
      Math.cos((step * Math.PI) / 10),
      Math.sin((step * Math.PI) / 10),
    ];
    const [b, c] =
      i % 2 ? [at(2 * i + 1), at(2 * i - 1)] : [at(2 * i - 1), at(2 * i + 1)];
    triangles.push([0, [0, 0], b, c]);
  }
  const along = (a: Point, b: Point): Point => [
    a[0] + (b[0] - a[0]) / golden,
    a[1] + (b[1] - a[1]) / golden,
  ];
  for (let k = 0; k < 5; k += 1)
    triangles = triangles.flatMap(([kind, a, b, c]): Triangle[] => {
      if (kind === 0) {
        const p = along(a, b);
        return [
          [0, c, p, b],
          [1, p, c, a],
        ];
      }
      const q = along(b, a);
      const r = along(b, c);
      return [
        [1, r, c, a],
        [1, q, r, b],
        [0, r, q, a],
      ];
    });
  pen.translate(size / 2, size / 2);
  const to = (point: Point): Point => [point[0] * radius, point[1] * radius];
  for (const [kind, a, b, c] of triangles) {
    pen.beginPath();
    pen.moveTo(...to(b));
    pen.lineTo(...to(a));
    pen.lineTo(...to(c));
    pen.closePath();
    pen.fillStyle = kind ? dark : light;
    pen.strokeStyle = pen.fillStyle;
    pen.lineWidth = 1;
    pen.fill();
    pen.stroke();
  }
  pen.strokeStyle = line;
  pen.lineWidth = size * 0.0055;
  pen.lineJoin = "round";
  pen.beginPath();
  for (const [, a, b, c] of triangles) {
    pen.moveTo(...to(c));
    pen.lineTo(...to(a));
    pen.lineTo(...to(b));
  }
  pen.stroke();
};

/** Hilbert's curve, fifth order. */
const hilbert: Draw = (pen, size, [, one = "", two = ""]) => {
  const side = 32;
  const step = (size * 0.86) / (side - 1);
  const points: Point[] = [];
  for (let d = 0; d < side * side; d += 1) {
    let x = 0;
    let y = 0;
    let t = d;
    for (let k = 1; k < side; k *= 2) {
      const rx = 1 & (t / 2);
      const ry = 1 & (t ^ rx);
      if (!ry) {
        if (rx) {
          x = k - 1 - x;
          y = k - 1 - y;
        }
        [x, y] = [y, x];
      }
      x += k * rx;
      y += k * ry;
      t = Math.floor(t / 4);
    }
    points.push([size * 0.07 + x * step, size * 0.07 + y * step]);
  }
  pen.lineWidth = step * 0.56;
  pen.lineCap = "square";
  const runs: [number, number, string][] = [
    [0, 341, one],
    [340, 683, two],
    [682, 1023, one],
  ];
  for (const [from, to, colour] of runs) {
    pen.strokeStyle = colour;
    pen.beginPath();
    for (const point of points.slice(from, to + 1)) pen.lineTo(...point);
    pen.stroke();
  }
};

/** A sunflower's seeds, each turned by the golden angle. */
const sunflower: Draw = (pen, size, [, a = "", b = "", c = ""]) => {
  const angle = Math.PI * (3 - Math.sqrt(5));
  const seeds = 620;
  const cycle = [a, b, a, c, a];
  for (let i = 4; i < seeds; i += 1) {
    const share = Math.sqrt(i / seeds);
    pen.fillStyle = cycle[i % 5] ?? a;
    pen.beginPath();
    pen.arc(
      size / 2 + size * 0.49 * share * Math.cos(i * angle),
      size / 2 + size * 0.49 * share * Math.sin(i * angle),
      size * (0.0021 + 0.0135 * share),
      0,
      7,
    );
    pen.fill();
  }
};

/** A cardioid as the envelope of 240 chords. */
const cardioid: Draw = (pen, size, [, line = ""]) => {
  const count = 240;
  const radius = size * 0.47;
  const at = (i: number): Point => [
    size / 2 - radius * Math.cos((2 * Math.PI * i) / count),
    size / 2 + radius * Math.sin((2 * Math.PI * i) / count),
  ];
  pen.strokeStyle = line;
  pen.lineWidth = size * 0.0021;
  pen.beginPath();
  for (let i = 0; i < count; i += 1) {
    pen.moveTo(...at(i));
    pen.lineTo(...at(2 * i));
  }
  pen.stroke();
  pen.lineWidth = size * 0.006;
  pen.beginPath();
  pen.arc(size / 2, size / 2, radius, 0, 7);
  pen.stroke();
};

/** The Lorenz attractor. */
const lorenz: Draw = (pen, size, [, gold = "", rose = ""]) => {
  let x = 0.1;
  let y = 0;
  let z = 0;
  const step = 0.0035;
  pen.lineWidth = size * 0.0014;
  for (let run = 0; run < 26; run += 1) {
    pen.strokeStyle = run % 4 === 3 ? rose : gold;
    pen.beginPath();
    for (let i = 0; i < 1100; i += 1) {
      const dx = 10 * (y - x);
      const dy = x * (28 - z) - y;
      const dz = x * y - (8 / 3) * z;
      x += dx * step;
      y += dy * step;
      z += dz * step;
      pen.lineTo(
        size / 2 + x * size * 0.0225,
        size * 0.985 - z * size * 0.0195,
      );
    }
    pen.stroke();
  }
};

const envelope: Draw = (pen, size, [cloth = "", flap = "", paper = ""]) => {
  const [x, y, w, h] = [size * 0.05, size * 0.2, size * 0.9, size * 0.6];
  pen.lineWidth = size * 0.008;
  pen.lineJoin = "round";
  pen.fillStyle = paper;
  pen.fillRect(x, y, w, h);
  pen.fillStyle = flap;
  pen.beginPath();
  pen.moveTo(x, y);
  pen.lineTo(x + w, y);
  pen.lineTo(x + w / 2, y + h * 0.58);
  pen.closePath();
  pen.fill();
  pen.strokeStyle = cloth;
  pen.beginPath();
  pen.moveTo(x, y + h);
  pen.lineTo(x + w * 0.4, y + h * 0.46);
  pen.moveTo(x + w, y + h);
  pen.lineTo(x + w * 0.6, y + h * 0.46);
  pen.stroke();
};

/** Heptagons, three to a corner, in the Poincaré disc. */
const heptagons =
  (tiles: Tile[]): Draw =>
  (pen, size, [cloth = "", sky = "", sun = "", deep = ""]) => {
    const radius = size * 0.498;
    const fills = [sun, sky, deep, sky, deep, sky];
    const lines = [0.007, 0.006, 0.004, 0.002, 0.001, 0.0004];
    pen.translate(size / 2, size / 2);
    for (const { d, p } of tiles) {
      pen.beginPath();
      for (const [x, y] of p) pen.lineTo(x * radius, -y * radius);
      pen.closePath();
      pen.fillStyle = fills[d] ?? sky;
      pen.fill();
      pen.strokeStyle = cloth;
      pen.lineWidth = size * (lines[d] ?? 0.0004);
      pen.stroke();
    }
  };

const FIGURES: Record<Exclude<TemplateId, "ieee">, Draw> = {
  lncs: penrose,
  acm: hilbert,
  elsevier: sunflower,
  article: cardioid,
  thesis: lorenz,
  letter: envelope,
};

export async function drawFigure(
  canvas: HTMLCanvasElement,
  id: TemplateId,
  colours: readonly string[],
): Promise<void> {
  const draw = id === "ieee" ? heptagons(await loadTiling()) : FIGURES[id];
  const size = canvas.clientWidth;
  const pen = canvas.getContext("2d");
  if (!size || !pen) return;
  const density = Math.min(2, devicePixelRatio || 1) * 1.5;
  canvas.width = size * density;
  canvas.height = size * density;
  pen.scale(density, density);
  draw(pen, size, colours);
}
