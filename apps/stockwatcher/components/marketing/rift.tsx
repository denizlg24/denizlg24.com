"use client";

import { type ReactNode, useRef } from "react";
import { tone, useMotion } from "./motion";

const night = tone.night;
const seed = 2408;
const lineBand = 0.09;
const edgeBand = 0.045;

function hash(a: number, b: number, salt: number) {
  let h =
    (Math.imul(a, 374761393) +
      Math.imul(b, 668265263) +
      Math.imul(salt, 2246822519)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

function noise1(x: number, salt: number) {
  const i = Math.floor(x);
  const a = hash(i, 0, salt);
  const b = hash(i + 1, 0, salt);
  return a + (b - a) * smooth(x - i);
}

function noise2(x: number, y: number, salt: number) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = smooth(x - i);
  const v = smooth(y - j);
  const top = hash(i, j, salt) + (hash(i + 1, j, salt) - hash(i, j, salt)) * u;
  const bottom =
    hash(i, j + 1, salt) +
    (hash(i + 1, j + 1, salt) - hash(i, j + 1, salt)) * u;
  return top + (bottom - top) * v;
}

function fbm(x: number, octaves: number) {
  let sum = 0;
  let amplitude = 0.5;
  let total = 0;
  for (let octave = 0; octave < octaves; octave++) {
    sum += noise1(x * 2 ** octave, seed + octave) * amplitude;
    total += amplitude;
    amplitude *= 0.5;
  }
  return sum / total;
}

type Field = {
  width: number;
  height: number;
  cell: number;
  columns: number;
  rows: number;
  /** Scroll progress at which each cell is gone. */
  openAt: Float32Array;
  /** Cells on the crack line itself: they glow longer before opening. */
  core: Uint8Array;
  tint: Float32Array;
};

function buildField(width: number, height: number, cell: number): Field {
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const count = columns * rows;
  const raw = new Float32Array(count);
  const openAt = new Float32Array(count);
  const core = new Uint8Array(count);
  const tint = new Float32Array(count);
  const reach = width * 0.5;
  const sway = Math.min(width * 0.17, 260);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < rows; row++) {
    const cy = (row + 0.5) * cell;
    const crack = width * 0.52 + sway * (fbm(cy / 340, 4) * 2 - 1);
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      const dx = Math.abs((column + 0.5) * cell - crack);
      tint[index] = hash(column, row, seed + 37);
      if (dx < cell * 0.8) {
        core[index] = 1;
        // The crack line lights and opens top to bottom before anything else.
        openAt[index] =
          0.1 + 0.08 * (row / rows) + 0.02 * hash(column, row, seed + 41);
        continue;
      }
      const value =
        (dx / reach) * 0.8 +
        (noise2(column / 4.5, row / 4.5, seed + 11) - 0.5) * 0.32 +
        (hash(column, row, seed + 23) - 0.5) * 0.1;
      raw[index] = value;
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }

  const span = max - min || 1;
  for (let index = 0; index < count; index++) {
    if (core[index]) continue;
    // sqrt holds the line narrow for a moment, then tears the rest faster.
    openAt[index] = 0.2 + 0.76 * Math.sqrt((raw[index] - min) / span);
  }
  return { width, height, cell, columns, rows, openAt, core, tint };
}

function draw(context: CanvasRenderingContext2D, field: Field, p: number) {
  const { cell, columns, rows, openAt, core, tint } = field;
  context.clearRect(0, 0, field.width, field.height);
  const surface = new Path2D();
  const grid = new Path2D();
  const ember = new Path2D();
  const accent = new Path2D();
  const amber = new Path2D();
  const flickerFrame = Math.floor(p * 260);

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      const line = core[index] === 1;
      const k = (p - openAt[index]) / (line ? lineBand : edgeBand);
      if (k >= 0) continue;
      const x = column * cell;
      const y = row * cell;
      if (k < -1) {
        surface.rect(x, y, cell, cell);
        grid.rect(x, y, cell, 1);
        continue;
      }
      const heat = k + 1;
      if (heat > 0.45 && hash(index, flickerFrame, seed + 51) < 0.3) continue;
      const shade = tint[index];
      if (line) {
        const size = Math.max(2, Math.round(cell * (1 - 0.5 * heat * heat)));
        const inset = (cell - size) / 2;
        surface.rect(x, y, cell, cell);
        (shade < 0.55 ? amber : accent).rect(x + inset, y + inset, size, size);
        continue;
      }
      const size = Math.max(2, Math.round(cell * (1 - 0.6 * heat)));
      const inset = (cell - size) / 2;
      const fall = Math.round(heat * heat * cell * 0.5);
      const target =
        shade < 0.07 || (heat > 0.8 && shade < 0.3)
          ? amber
          : shade < 0.28
            ? accent
            : ember;
      target.rect(x + inset, y + inset + fall, size, size);
    }
  }

  context.fillStyle = night["--mk-bg"];
  context.fill(surface);
  context.fillStyle = night["--mk-grid"];
  context.fill(grid);
  context.fillStyle = night["--muted"];
  context.fill(ember);
  context.fillStyle = night["--mk-accent"];
  context.fill(accent);
  context.fillStyle = night["--mk-amber"];
  context.fill(amber);
}

/**
 * The night layer breaks along a meandering crack into baseline-grid pixels
 * and tears away to reveal this paper section, scrubbed by scroll. Without
 * motion (or JS) the section simply renders on paper.
 */
export function Rift({
  id,
  className,
  labelledBy,
  children,
}: {
  id?: string;
  className?: string;
  labelledBy?: string;
  children: ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useMotion(wrap, ({ motion, wide }, { gsap }) => {
    const root = wrap.current;
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!root || !canvas || !context || !motion) return;

    const cell = wide ? 24 : 12;
    const state = { p: 0 };
    let field: Field | null = null;
    let drawn = -1;
    let visible = false;

    const render = () => {
      if (!field) return;
      const p = Math.min(1, Math.max(0, state.p));
      if (p === drawn) return;
      drawn = p;
      const shown = p < 1;
      if (shown !== visible) {
        visible = shown;
        canvas.toggleAttribute("data-on", shown);
      }
      if (shown) draw(context, field, p);
      else context.clearRect(0, 0, field.width, field.height);
    };

    const resize = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      if (field && field.width === width && field.height === height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      field = buildField(width, height, cell);
      drawn = -1;
      render();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    gsap.to(state, {
      p: 1,
      ease: "none",
      onUpdate: render,
      scrollTrigger: {
        trigger: root,
        start: wide ? "top 70%" : "top 80%",
        end: wide ? "top -60%" : "top 5%",
        scrub: 0.4,
      },
    });
    render();

    return () => {
      observer.disconnect();
      canvas.removeAttribute("data-on");
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
    };
  });

  return (
    <div ref={wrap} className="mk-rift">
      <canvas ref={canvasRef} className="mk-rift-canvas" aria-hidden />
      <section
        id={id}
        className={className}
        data-tone="paper"
        aria-labelledby={labelledBy}
      >
        {children}
      </section>
    </div>
  );
}
