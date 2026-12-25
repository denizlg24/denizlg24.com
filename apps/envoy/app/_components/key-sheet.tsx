"use client";

import { MoveHorizontal } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type FillRandom,
  keySheet,
  type Rgb,
  randomSheet,
  settleOffset,
  sheetPixels,
} from "@/lib/visual-cryptography";

const SECRET = ["DB_URL=", "postgres"] as const;
const WHITE: Rgb = [255, 255, 255];
const FILE_INK: Rgb = [43, 71, 255];
const KEY_INK: Rgb = [242, 17, 79];
const KEY_PAPER: Rgb = [255, 217, 226];

const INTRO_OFFSET = 44;
const INTRO_DELAY_MS = 700;
const INTRO_MS = 1500;
const SETTLE_MS = 260;
/** How much of the key stays on screen at either end of its track. */
const KEPT_IN_VIEW = 0.3;

const fillRandom: FillRandom = (bytes) => {
  crypto.getRandomValues(bytes);
};

interface Layout {
  /** CSS pixels per dot, a whole number of device pixels. */
  dot: number;
  left: number;
  top: number;
  width: number;
  height: number;
  min: number;
  max: number;
}

function paint(
  canvas: HTMLCanvasElement,
  sheet: Uint8Array,
  columns: number,
  dot: number,
  ink: Rgb,
  paper: Rgb,
) {
  const width = columns * 2;
  const height = (sheet.length / columns) * 2;
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = `${width * dot}px`;
  canvas.style.height = `${height * dot}px`;
  canvas
    .getContext("2d")
    ?.putImageData(
      new ImageData(sheetPixels(sheet, columns, ink, paper), width, height),
      0,
      0,
    );
}

function secretCells(columns: number, rows: number, fontFamily: string) {
  const cells = new Uint8Array(columns * rows);
  const canvas = document.createElement("canvas");
  canvas.width = columns;
  canvas.height = rows;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return cells;

  context.font = `800 100px ${fontFamily}`;
  const widest = Math.max(
    ...SECRET.map((line) => context.measureText(line).width),
  );
  const size = Math.min(((columns - 6) / widest) * 100, rows / 2.35);
  const leading = Math.min(size * 1.25, rows / 2.05);
  context.font = `800 ${size}px ${fontFamily}`;
  context.textBaseline = "middle";
  for (const [index, line] of SECRET.entries()) {
    context.fillText(
      line,
      (columns - (widest * size) / 100) / 2,
      rows / 2 + (index - 0.5) * leading,
    );
  }
  const { data } = context.getImageData(0, 0, columns, rows);
  for (let index = 0; index < cells.length; index++) {
    cells[index] = (data[index * 4 + 3] ?? 0) > 110 ? 1 : 0;
  }
  return cells;
}

export function KeySheet() {
  const band = useRef<HTMLDivElement>(null);
  const fileCanvas = useRef<HTMLCanvasElement>(null);
  const keyCanvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ pointer: number; x: number; offset: number }>(null);
  const frame = useRef(0);
  const introDone = useRef(false);
  const [layout, setLayout] = useState<Layout>();
  const [offset, setOffset] = useState(INTRO_OFFSET);

  useEffect(() => {
    const element = band.current;
    if (!element) return;
    let active = true;
    let drawn = "";

    const draw = async () => {
      const fontFamily = getComputedStyle(element).fontFamily;
      await document.fonts
        .load(`800 40px ${fontFamily}`, SECRET.join(""))
        .catch(() => []);
      const file = fileCanvas.current;
      const key = keyCanvas.current;
      const { clientWidth: width, clientHeight: height } = element;
      const ratio = window.devicePixelRatio || 1;
      const signature = `${width}x${height}@${ratio}`;
      if (!active || !file || !key || !width || signature === drawn) return;
      drawn = signature;

      const wanted = width < 640 ? 2 : width < 1100 ? 3 : width < 2000 ? 4 : 5;
      const dot = Math.max(1, Math.round(wanted * ratio)) / ratio;
      const cell = dot * 2;
      const gutter = width < 640 ? 16 : width < 1024 ? 32 : 56;
      const keyWidth = Math.min(width - gutter * 2, Math.max(width * 0.7, 560));
      const columns = Math.ceil(width / cell);
      const rows = Math.ceil(height / cell);
      const sheet = {
        column: Math.round(gutter / cell),
        row: Math.round((width < 640 ? 20 : 28) / cell),
        columns: Math.floor(keyWidth / cell),
        rows: 0,
      };
      sheet.rows = Math.floor(height / cell) - sheet.row * 2;
      if (sheet.columns < 1 || sheet.rows < 1) return;

      const filePatterns = randomSheet(columns * rows, fillRandom);
      paint(file, filePatterns, columns, dot, FILE_INK, WHITE);
      paint(
        key,
        keySheet(
          filePatterns,
          columns,
          sheet,
          secretCells(sheet.columns, sheet.rows, fontFamily),
        ),
        sheet.columns,
        dot,
        KEY_INK,
        KEY_PAPER,
      );

      const left = sheet.column * cell;
      const sheetWidth = sheet.columns * cell;
      setLayout({
        dot,
        left,
        top: sheet.row * cell,
        width: sheetWidth,
        height: sheet.rows * cell,
        min: Math.ceil(-left - sheetWidth * (1 - KEPT_IN_VIEW)),
        max: Math.floor(width - left - sheetWidth * KEPT_IN_VIEW),
      });
    };

    const redraw = () => void draw();
    const observer = new ResizeObserver(redraw);
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, []);

  const animate = (from: number, to: number, duration: number) => {
    cancelAnimationFrame(frame.current);
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration));
      setOffset(from + (to - from) * (1 - (1 - progress) ** 4));
      if (progress < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };
  const animateRef = useRef(animate);

  const ready = layout !== undefined;
  useEffect(() => {
    if (!ready || introDone.current) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      introDone.current = true;
      setOffset(0);
      return;
    }
    const timer = window.setTimeout(() => {
      if (introDone.current) return;
      introDone.current = true;
      animateRef.current(INTRO_OFFSET, 0, INTRO_MS);
    }, INTRO_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [ready]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const takeOver = () => {
    introDone.current = true;
    cancelAnimationFrame(frame.current);
  };

  const cell = (layout?.dot ?? 4) * 2;
  const held = layout
    ? Math.min(layout.max, Math.max(layout.min, offset))
    : offset;
  const placed = layout
    ? Math.round(held * (window.devicePixelRatio || 1)) /
      (window.devicePixelRatio || 1)
    : held;
  const steps = Math.round(placed / cell);
  const aligned = placed === 0;
  const distance = Math.max(1, Math.abs(steps));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    takeOver();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      offset: placed,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!layout || from?.pointer !== event.pointerId) return;
    setOffset(
      settleOffset(
        from.offset + event.clientX - from.x,
        layout.dot,
        layout.min,
        layout.max,
      ),
    );
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!layout || drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    const settled = settleOffset(placed, cell * 3, layout.min, layout.max);
    if (settled === placed) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setOffset(settled);
    } else {
      animate(placed, settled, SETTLE_MS);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!layout) return;
    const moves: Record<string, number> = {
      ArrowLeft: (steps - 1) * cell,
      ArrowDown: (steps - 1) * cell,
      ArrowRight: (steps + 1) * cell,
      ArrowUp: (steps + 1) * cell,
      PageDown: (steps - 10) * cell,
      PageUp: (steps + 10) * cell,
      Home: layout.min,
      End: layout.max,
      Enter: 0,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    takeOver();
    setOffset(settleOffset(next, cell / 2, layout.min, layout.max));
  };

  return (
    <div
      ref={band}
      className="relative isolate h-[clamp(16rem,38svh,42rem)] sm:h-[clamp(17rem,50svh,42rem)] w-full overflow-hidden bg-white font-mono"
    >
      <canvas
        ref={fileCanvas}
        className="absolute top-0 left-0 max-w-none [image-rendering:pixelated]"
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label="Your key sheet. Slide it over the file to read it"
        aria-orientation="horizontal"
        aria-valuemin={layout ? Math.round(layout.min / cell) : 0}
        aria-valuemax={layout ? Math.round(layout.max / cell) : 0}
        aria-valuenow={steps}
        aria-valuetext={
          aligned
            ? `Aligned. The sample file reads ${SECRET.join("")}`
            : `${distance} ${distance === 1 ? "step" : "steps"} ${placed < 0 ? "left" : "right"} of aligned. Only noise`
        }
        data-aligned={aligned}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
        className={`absolute cursor-grab touch-pan-y select-none mix-blend-multiply outline-3 outline-foreground focus-visible:outline-6 active:cursor-grabbing ${ready ? "" : "invisible"}`}
        style={{
          left: layout?.left,
          top: layout?.top,
          width: layout?.width,
          height: layout?.height,
          transform: `translateX(${placed}px)`,
        }}
      >
        <canvas
          ref={keyCanvas}
          className="block max-w-none [image-rendering:pixelated]"
        />
      </div>
      {layout ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute flex h-9 w-max -translate-x-full items-center gap-2 bg-foreground px-3.5 font-sans text-sm font-semibold text-white sm:h-11 sm:px-5 sm:text-base"
          style={{
            left: layout.left + layout.width + placed,
            top: layout.top,
          }}
        >
          <MoveHorizontal className="size-4" />
          Your key
        </div>
      ) : null}
    </div>
  );
}
