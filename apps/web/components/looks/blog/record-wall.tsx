"use client";

import {
  AnimatePresence,
  motion,
  useAnimationFrame,
  useInView,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import Link from "next/link";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";

export interface WallPost {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  date: string;
  timeToRead: number;
  tags: string[];
}

interface RecordWallProps {
  posts: WallPost[];
  views?: Record<string, number>;
  className?: string;
}

interface Palette {
  bg: string;
  fg: string;
  accent: string;
  ink: string;
}

const PIXEL_PALETTES: readonly Palette[] = [
  { bg: "#2e4a35", fg: "#a7c98a", accent: "#f2d16b", ink: "#142018" },
  { bg: "#1d2b3a", fg: "#9fc2c9", accent: "#e8e1c0", ink: "#0d141c" },
  { bg: "#5b3a29", fg: "#e9b86a", accent: "#f4e9c8", ink: "#24160f" },
  { bg: "#3d5a2a", fg: "#d8e6a0", accent: "#e07a4f", ink: "#18240f" },
  { bg: "#6b2f34", fg: "#f0c0a0", accent: "#ffe9b0", ink: "#26121a" },
  { bg: "#c9b88a", fg: "#2a3a22", accent: "#6f8f3f", ink: "#3d2f1c" },
];

const ART = 100;
const COVER_GRID = 24;
const DISC_GRID = 32;

type Point = readonly [number, number];

type Shape =
  | { kind: "rect"; x: number; y: number; w: number; h: number; fill: string }
  | { kind: "circle"; cx: number; cy: number; r: number; fill: string }
  | { kind: "poly"; points: readonly Point[]; fill: string };

interface Typo {
  lines: string[];
  size: number;
  x: number;
  y: number;
  fill: string;
  anchor: "start" | "middle" | "end";
}

interface Art {
  palette: Palette;
  shapes: Shape[];
  title: Typo;
  catalog: Typo;
}

function hashString(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function paletteFor(slug: string): Palette {
  return PIXEL_PALETTES[hashString(`${slug}:palette`) % PIXEL_PALETTES.length];
}

function wedge(
  cx: number,
  cy: number,
  r: number,
  from: number,
  to: number,
  fill: string,
): Shape {
  const points: Point[] = [[cx, cy]];
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    points.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return { kind: "poly", points, fill };
}

function wrapTitle(title: string, maxChars: number, maxLines: number) {
  const words = title.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length > maxChars && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1].replace(/[.,;:]?$/, "")}…`;
    return kept;
  }
  return lines;
}

function shortTitle(title: string, max: number) {
  return title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title;
}

function buildArt(post: WallPost): Art {
  const seed = hashString(post.slug);
  const rand = seeded(seed);
  const p = paletteFor(post.slug);
  const pick = <T,>(items: readonly T[]): T =>
    items[Math.floor(rand() * items.length)];
  const shapes: Shape[] = [];
  const corner: Typo = {
    lines: [shortTitle(post.title, 26)],
    size: 5,
    x: 7,
    y: 11,
    fill: p.ink,
    anchor: "start",
  };
  const catalog: Typo = {
    lines: [`DLG ${String(seed % 1000).padStart(3, "0")}`],
    size: 3.6,
    x: 93,
    y: 94,
    fill: p.fg,
    anchor: "end",
  };

  const composition = seed % 6;

  if (composition === 0) {
    const cx = pick([100, 82, 70]);
    const cy = pick([100, 78, 64]);
    const rings = 5 + Math.floor(rand() * 3);
    const step = 15 + rand() * 6;
    const cycle = [p.fg, p.accent, p.bg, p.ink];
    const offset = Math.floor(rand() * cycle.length);
    for (let k = rings; k >= 1; k--) {
      shapes.push({
        kind: "circle",
        cx,
        cy,
        r: k * step,
        fill: cycle[(k + offset) % cycle.length],
      });
    }
    shapes.push({ kind: "rect", x: 0, y: 0, w: 100, h: 18, fill: p.bg });
    catalog.fill = p.bg;
  } else if (composition === 1) {
    const horizon = 46 + rand() * 10;
    const sunX = 24 + rand() * 52;
    shapes.push({
      kind: "circle",
      cx: sunX,
      cy: horizon - 4,
      r: 16 + rand() * 8,
      fill: p.accent,
    });
    let y = horizon;
    let i = 0;
    const bands = [p.fg, p.ink, p.accent];
    while (y < 100) {
      const h = 4 + rand() * 9;
      shapes.push({
        kind: "rect",
        x: 0,
        y,
        w: 100,
        h,
        fill: bands[i % bands.length],
      });
      y += h + 2 + rand() * 4;
      i++;
    }
    catalog.fill = p.ink;
  } else if (composition === 2) {
    const horizon = 58 + rand() * 12;
    const sunX = 30 + rand() * 40;
    const r = 22 + rand() * 12;
    shapes.push({ kind: "circle", cx: sunX, cy: horizon, r, fill: p.fg });
    if (rand() > 0.5) {
      shapes.push({
        kind: "circle",
        cx: sunX + r * 0.38,
        cy: horizon - r * 0.3,
        r: r * 0.86,
        fill: p.bg,
      });
    }
    shapes.push({
      kind: "rect",
      x: 0,
      y: horizon,
      w: 100,
      h: 100 - horizon,
      fill: p.ink,
    });
    for (let k = 0; k < 4; k++) {
      const w = r * 1.6 * (1 - k * 0.22);
      shapes.push({
        kind: "rect",
        x: sunX - w / 2,
        y: horizon + 5 + k * 6,
        w,
        h: 2.2,
        fill: p.accent,
      });
    }
  } else if (composition === 3) {
    shapes.push({
      kind: "circle",
      cx: 20 + rand() * 60,
      cy: 30 + rand() * 12,
      r: 10 + rand() * 8,
      fill: p.accent,
    });
    const groundY = 80;
    const trees = 3 + Math.floor(rand() * 4);
    for (let t = 0; t < trees; t++) {
      const x = 8 + ((t + rand() * 0.6) * 84) / trees;
      const height = 30 + rand() * 30;
      const halfW = 7 + rand() * 6;
      const fill = t % 2 === 0 ? p.ink : p.fg;
      for (let tier = 0; tier < 3; tier++) {
        const base = groundY - (tier * height) / 3.4;
        const w = halfW * (1 - tier * 0.22);
        shapes.push({
          kind: "poly",
          points: [
            [x - w, base],
            [x + w, base],
            [x, base - height / 2.1],
          ],
          fill,
        });
      }
    }
    shapes.push({
      kind: "rect",
      x: 0,
      y: groundY,
      w: 100,
      h: 100 - groundY,
      fill: p.ink,
    });
  } else if (composition === 4) {
    const cells = [p.bg, p.fg, p.accent, p.ink];
    const shift = Math.floor(rand() * 4);
    for (let q = 0; q < 4; q++) {
      const x = (q % 2) * 50;
      const y = Math.floor(q / 2) * 50;
      const cellFill = cells[(q + shift) % 4];
      const arcFill = cells[(q + shift + 2) % 4];
      shapes.push({ kind: "rect", x, y, w: 50, h: 50, fill: cellFill });
      const cornerIndex = Math.floor(rand() * 4);
      const cx = x + (cornerIndex % 2) * 50;
      const cy = y + Math.floor(cornerIndex / 2) * 50;
      const start = [0, Math.PI / 2, -Math.PI / 2, Math.PI][cornerIndex];
      shapes.push(wedge(cx, cy, 50, start, start + Math.PI / 2, arcFill));
    }
    shapes.push({ kind: "rect", x: 0, y: 0, w: 100, h: 16, fill: p.bg });
    catalog.fill = p.bg;
  } else {
    shapes.push({ kind: "rect", x: 0, y: 64, w: 100, h: 36, fill: p.accent });
    shapes.push({
      kind: "circle",
      cx: 78 + rand() * 10,
      cy: 64,
      r: 9 + rand() * 6,
      fill: p.fg,
    });
    const lines = wrapTitle(post.title, 11, 4);
    const longest = Math.max(...lines.map((l) => l.length), 4);
    const size = Math.max(
      8,
      Math.min(22, 86 / (longest * 0.56), 50 / lines.length),
    );
    catalog.fill = p.bg;
    return {
      palette: p,
      shapes,
      title: {
        lines,
        size,
        x: 7,
        y: 8 + size * 0.9,
        fill: p.fg,
        anchor: "start",
      },
      catalog,
    };
  }

  return { palette: p, shapes, title: corner, catalog };
}

function contains(shape: Shape, x: number, y: number) {
  if (shape.kind === "rect") {
    return (
      x >= shape.x &&
      x < shape.x + shape.w &&
      y >= shape.y &&
      y < shape.y + shape.h
    );
  }
  if (shape.kind === "circle") {
    const dx = x - shape.cx;
    const dy = y - shape.cy;
    return dx * dx + dy * dy <= shape.r * shape.r;
  }
  let inside = false;
  const pts = shape.points;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

interface Run {
  x: number;
  y: number;
  w: number;
  fill: string;
}

function rasterize(
  grid: number,
  sample: (x: number, y: number) => string | null,
) {
  const cell = ART / grid;
  const rows: Run[][] = [];
  for (let j = 0; j < grid; j++) {
    const runs: Run[] = [];
    let start = 0;
    let prev: string | null = null;
    for (let i = 0; i <= grid; i++) {
      const fill =
        i < grid ? sample((i + 0.5) * cell, (j + 0.5) * cell) : "\u0000";
      if (i === 0) {
        prev = fill;
        continue;
      }
      if (fill !== prev) {
        if (prev !== null) {
          runs.push({
            x: start * cell,
            y: j * cell,
            w: (i - start) * cell,
            fill: prev,
          });
        }
        start = i;
        prev = fill;
      }
    }
    rows.push(runs);
  }
  return { cell, runs: rows.flat() };
}

function TypoText({ typo, className }: { typo: Typo; className: string }) {
  return (
    <text
      className={className}
      fill={typo.fill}
      fontSize={typo.size}
      textAnchor={typo.anchor}
      x={typo.x}
      y={typo.y}
    >
      {typo.lines.map((line, i) => (
        <tspan
          key={`${i}-${line}`}
          x={typo.x}
          dy={i === 0 ? 0 : typo.size * 1.02}
        >
          {line}
        </tspan>
      ))}
    </text>
  );
}

function CoverArt({ art }: { art: Art }) {
  const { palette } = art;
  const { cell, runs } = rasterize(COVER_GRID, (x, y) => {
    let fill = palette.bg;
    for (const shape of art.shapes) {
      if (contains(shape, x, y)) fill = shape.fill;
    }
    return fill;
  });
  return (
    <svg
      aria-hidden="true"
      className="block size-full"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${ART} ${ART}`}
    >
      <rect fill={palette.bg} height={ART} width={ART} />
      {runs.map((run) =>
        run.fill === palette.bg ? null : (
          <rect
            fill={run.fill}
            height={cell + 0.05}
            key={`${run.x}-${run.y}`}
            width={run.w + 0.05}
            x={run.x}
            y={run.y}
          />
        ),
      )}
      <TypoText className="font-pixel" typo={art.title} />
      <TypoText className="font-pixel" typo={art.catalog} />
    </svg>
  );
}

function DiscArt({ palette }: { palette: Palette }) {
  const { cell, runs } = rasterize(DISC_GRID, (x, y) => {
    const dx = x - 50;
    const dy = y - 50;
    const d = Math.sqrt(dx * dx + dy * dy) / 50;
    if (d > 1 || d < 0.06) return null;
    if (d > 0.93) return "#0b0f0b";
    if (d < 0.34) {
      if (d > 0.29) return palette.accent;
      if (dy < -6 && dy > -14 && Math.abs(dx) < 5) return palette.ink;
      return palette.bg;
    }
    const angle = Math.atan2(dy, dx);
    const sheen = angle > -1.05 && angle < -0.45;
    if (sheen && d > 0.42 && d < 0.88) return "#3a4a40";
    return Math.floor(d * 14) % 2 === 0 ? "#141a14" : "#1e261f";
  });
  return (
    <svg
      aria-hidden="true"
      className="block size-full"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${ART} ${ART}`}
    >
      {runs.map((run) => (
        <rect
          fill={run.fill}
          height={cell + 0.05}
          key={`${run.x}-${run.y}`}
          width={run.w + 0.05}
          x={run.x}
          y={run.y}
        />
      ))}
    </svg>
  );
}

function SpinningDisc({
  palette,
  spinning,
}: {
  palette: Palette;
  spinning: boolean;
}) {
  const angle = useMotionValue(0);
  const rotate = useTransform(angle, (v) => Math.round(v / 22.5) * 22.5);
  const degreesPerMs = 360 / 4800;

  useAnimationFrame((_, delta) => {
    if (!spinning) return;
    angle.set((angle.get() + delta * degreesPerMs) % 360);
  });

  return (
    <motion.div className="size-full" style={{ rotate }}>
      <DiscArt palette={palette} />
    </motion.div>
  );
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Flight {
  post: WallPost;
  from: Rect;
  to: Rect;
  key: number;
}

function relativeRect(el: Element, origin: DOMRect): Rect {
  const r = el.getBoundingClientRect();
  return {
    x: r.left - origin.left,
    y: r.top - origin.top,
    w: r.width,
    h: r.height,
  };
}

function formatDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function yearMark(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : `’${String(date.getUTCFullYear()).slice(2)}`;
}

function spineWidth(timeToRead: number) {
  return Math.round(17 + Math.min(Math.max(timeToRead, 1), 20) * 1.15);
}

export function RecordWall({ posts, views, className }: RecordWallProps) {
  if (posts.length === 0) return null;
  return <RecordWallRoom className={className} posts={posts} views={views} />;
}

function RecordWallRoom({ posts, views, className }: RecordWallProps) {
  const reduced = useReducedMotion() === true;

  const rootRef = useRef<HTMLElement>(null);
  const sleeveRef = useRef<HTMLAnchorElement>(null);
  const shelfRef = useRef<HTMLDivElement>(null);
  const spineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const drag = useRef({
    active: false,
    moved: false,
    startX: 0,
    startScroll: 0,
    pointer: -1,
  });
  const flightCounter = useRef(0);

  const [selectedId, setSelectedId] = useState(posts[0].id);
  const [focusIndex, setFocusIndex] = useState(0);
  const [flight, setFlight] = useState<Flight | null>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const inView = useInView(rootRef, { amount: 0.25 });

  const current = posts.find((p) => p.id === selectedId) ?? posts[0];
  const currentIndex = posts.indexOf(current);
  const currentArt = buildArt(current);
  const activeFocus = Math.min(focusIndex, posts.length - 1);
  const vacantId = flight?.post.id ?? current.id;
  const shown = flight?.post ?? current;
  const shownIndex = posts.indexOf(shown);
  const viewCount = views?.[shown.id];

  useEffect(() => {
    const el = shelfRef.current;
    if (!el) return;

    const measure = () => {
      const max = el.scrollWidth - el.clientWidth;
      const start = el.scrollLeft > 2;
      const end = el.scrollLeft < max - 2;
      setEdges((prev) =>
        prev.start === start && prev.end === end ? prev : { start, end },
      );
    };

    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      if (event.deltaY < 0 && el.scrollLeft <= 0) return;
      if (event.deltaY > 0 && el.scrollLeft >= max - 1) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  const select = (post: WallPost, spine: HTMLElement) => {
    if (post.id === current.id && !flight) return;
    const root = rootRef.current;
    const sleeve = sleeveRef.current;
    if (reduced || !root || !sleeve) {
      setFlight(null);
      setSelectedId(post.id);
      return;
    }
    const origin = root.getBoundingClientRect();
    flightCounter.current += 1;
    setFlight({
      post,
      from: relativeRect(spine, origin),
      to: relativeRect(sleeve, origin),
      key: flightCounter.current,
    });
  };

  const land = (post: WallPost) => {
    setSelectedId(post.id);
    setFlight(null);
  };

  const focusSpine = (index: number) => {
    const next = (index + posts.length) % posts.length;
    setFocusIndex(next);
    const el = spineRefs.current[next];
    el?.focus();
    el?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: reduced ? "auto" : "smooth",
    });
  };

  const onToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = {
      ArrowRight: activeFocus + 1,
      ArrowLeft: activeFocus - 1,
      Home: 0,
      End: posts.length - 1,
    };
    const target = keys[event.key];
    if (target === undefined) return;
    event.preventDefault();
    focusSpine(target);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const el = shelfRef.current;
    if (!el) return;
    drag.current = {
      active: true,
      moved: false,
      startX: event.clientX,
      startScroll: el.scrollLeft,
      pointer: event.pointerId,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const el = shelfRef.current;
    if (!state.active || !el) return;
    const dx = event.clientX - state.startX;
    if (!state.moved && Math.abs(dx) > 5) {
      state.moved = true;
      el.setPointerCapture(state.pointer);
    }
    if (state.moved) el.scrollLeft = state.startScroll - dx;
  };

  const endDrag = () => {
    const el = shelfRef.current;
    const state = drag.current;
    if (el && state.moved && el.hasPointerCapture(state.pointer)) {
      el.releasePointerCapture(state.pointer);
    }
    state.active = false;
  };

  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!drag.current.moved) return;
    drag.current.moved = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const shelfMask = (() => {
    const fade = "40px";
    const left = edges.start ? `transparent 0, #000 ${fade}` : "#000 0";
    const right = edges.end
      ? `#000 calc(100% - ${fade}), transparent 100%`
      : "#000 100%";
    return `linear-gradient(to right, ${left}, ${right})`;
  })();

  const sleeveShadow = "8px 8px 0 rgba(0,0,0,0.45), 4px 4px 0 rgba(0,0,0,0.25)";

  return (
    <section
      aria-label="Posts"
      className={[
        "relative isolate overflow-hidden px-5 pt-10 pb-0 md:px-10 md:pt-16 [image-rendering:pixelated]",
        className ?? "",
      ].join(" ")}
      ref={rootRef}
      style={{ background: "var(--background)" }}
    >
      <div className="grid items-end gap-8 md:grid-cols-[auto_minmax(0,1fr)] md:gap-14">
        <div
          className="relative"
          style={
            { ["--s" as string]: "clamp(190px, 56vw, 340px)" } as CSSProperties
          }
        >
          <div
            className="relative"
            style={{ width: "calc(var(--s) * 1.45)", height: "var(--s)" }}
          >
            <motion.div
              animate={{ x: flight ? "0%" : "46%" }}
              className="absolute top-[3%] left-[3%] z-0 size-[calc(var(--s)*0.94)] rounded-full"
              initial={reduced ? false : { x: "0%" }}
              key={current.id}
              style={{ filter: "drop-shadow(6px 6px 0 rgba(0,0,0,0.4))" }}
              transition={
                reduced
                  ? { duration: 0 }
                  : flight
                    ? { duration: 0.15, ease: "easeIn" }
                    : { duration: 0.3, delay: 0.02, ease: [0.22, 1, 0.36, 1] }
              }
            >
              <SpinningDisc
                palette={currentArt.palette}
                spinning={inView && !reduced && !flight}
              />
            </motion.div>

            <motion.div
              animate={{ opacity: flight ? 0 : 1 }}
              className="absolute top-0 left-0 z-10 size-(--s)"
              transition={{ duration: flight && !reduced ? 0.12 : 0 }}
            >
              <Link
                aria-hidden="true"
                className="block size-full overflow-hidden"
                href={`/blog/${current.slug}`}
                ref={sleeveRef}
                style={{ boxShadow: sleeveShadow }}
                tabIndex={-1}
              >
                <CoverArt art={currentArt} />
              </Link>
            </motion.div>
          </div>
          <div
            aria-hidden="true"
            className="relative z-20 -mx-3 h-2.5"
            style={{
              background: "#5a3d27",
              boxShadow: "0 4px 0 #3b2818, 0 8px 0 rgba(0,0,0,0.35)",
            }}
          />
        </div>

        <div aria-live="polite" className="max-w-md pb-6 md:pb-10">
          <AnimatePresence initial={false} mode="wait">
            <motion.div
              animate={{ opacity: 1, y: 0 }}
              exit={
                reduced
                  ? { opacity: 1 }
                  : { opacity: 0, y: -4, transition: { duration: 0.08 } }
              }
              initial={reduced ? false : { opacity: 0, y: 8 }}
              key={shown.id}
              transition={{ duration: reduced ? 0 : 0.15 }}
            >
              <p
                className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums uppercase tracking-[0.14em] font-pixel tracking-normal"
                style={{ color: "var(--foreground)" }}
              >
                <span style={{ color: "var(--accent-strong)" }}>
                  {String(shownIndex + 1).padStart(2, "0")} /{" "}
                  {String(posts.length).padStart(2, "0")}
                </span>
                <time dateTime={shown.date}>{formatDate(shown.date)}</time>
                <span>{shown.timeToRead} min</span>
                <span>
                  {viewCount === undefined
                    ? "—"
                    : viewCount.toLocaleString("en-US")}{" "}
                  views
                </span>
              </p>
              <h2
                className="mt-4 text-3xl leading-[1.1] text-balance md:text-4xl font-pixel"
                style={{ color: "var(--accent-strong)" }}
              >
                {shown.title}
              </h2>
              {shown.excerpt ? (
                <p
                  className="mt-4 line-clamp-4 text-pretty text-[0.95rem] leading-relaxed"
                  style={{ color: "var(--foreground)" }}
                >
                  {shown.excerpt}
                </p>
              ) : null}
              {shown.tags.length > 0 ? (
                <p
                  className="mt-4 text-sm font-pixel"
                  style={{ color: "var(--foreground)" }}
                >
                  {shown.tags.map((tag, i) => (
                    <span key={tag}>
                      {i > 0 ? (
                        <span className="mx-1.5 opacity-50">·</span>
                      ) : null}
                      #{tag}
                    </span>
                  ))}
                </p>
              ) : null}
              <Link
                className="mt-6 inline-flex items-center gap-2 text-sm font-medium underline decoration-1 underline-offset-[6px] outline-none transition-[text-underline-offset] hover:underline-offset-[9px] focus-visible:outline-2 focus-visible:outline-offset-4 motion-reduce:transition-none font-pixel"
                href={`/blog/${shown.slug}`}
                style={{
                  color: "var(--accent-strong)",
                  outlineColor: "var(--accent-strong)",
                }}
              >
                Read<span aria-hidden="true">→</span>
              </Link>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      <div className="relative -mx-5 mt-8 md:-mx-10 md:mt-12">
        <div
          aria-label="Posts on the shelf"
          aria-orientation="horizontal"
          className="flex cursor-grab items-end gap-[3px] overflow-x-auto overscroll-x-contain px-5 pt-10 [scrollbar-width:none] active:cursor-grabbing md:px-10 [&::-webkit-scrollbar]:hidden"
          onClickCapture={onClickCapture}
          onKeyDown={onToolbarKeyDown}
          onPointerCancel={endDrag}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          ref={shelfRef}
          role="toolbar"
          style={{ maskImage: shelfMask, WebkitMaskImage: shelfMask }}
        >
          {posts.map((post, i) => {
            const palette = paletteFor(post.slug);
            const vacant = post.id === vacantId;
            const width = spineWidth(post.timeToRead);
            return (
              <button
                aria-label={post.title}
                aria-pressed={post.id === current.id}
                className={[
                  "group/spine relative h-36 shrink-0 outline-none [transform-style:preserve-3d] focus-visible:z-10 md:h-44",
                  vacant
                    ? ""
                    : "[transform:perspective(700px)_translateY(0)_rotateY(0deg)] hover:z-10 hover:[transform:perspective(700px)_translateY(-20px)_rotateY(-24deg)] focus-visible:[transform:perspective(700px)_translateY(-20px)_rotateY(-24deg)]",
                  "transition-transform duration-200 ease-[steps(3)]",
                  "motion-reduce:transition-none",
                ].join(" ")}
                key={post.id}
                onClick={(event) => {
                  setFocusIndex(i);
                  select(post, event.currentTarget);
                }}
                onFocus={() => setFocusIndex(i)}
                ref={(el) => {
                  spineRefs.current[i] = el;
                }}
                style={{ width }}
                tabIndex={i === activeFocus ? 0 : -1}
                type="button"
              >
                {vacant ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-full border border-dashed opacity-60 group-focus-visible/spine:opacity-100"
                    style={{ borderColor: "var(--border)" }}
                  />
                ) : (
                  <>
                    <span
                      aria-hidden="true"
                      className="absolute top-0 left-full h-full origin-left [backface-visibility:hidden] [transform:rotateY(90deg)]"
                      style={{
                        width: "var(--spine-depth, 9rem)",
                        background: `radial-gradient(circle at 32% 50%, ${palette.accent} 0 22%, ${palette.bg} 22% 38%, ${palette.fg} 38%)`,
                      }}
                    />
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 flex flex-col items-center overflow-hidden"
                      style={{
                        background: palette.bg,
                        boxShadow:
                          "inset -3px 0 0 rgba(0,0,0,0.35), inset 2px 0 0 rgba(255,255,255,0.14)",
                      }}
                    >
                      <span
                        className="h-2 w-full shrink-0"
                        style={{ background: palette.accent }}
                      />
                      <span
                        className="min-h-0 flex-1 rotate-180 overflow-hidden py-2 text-[11px] leading-none text-ellipsis whitespace-nowrap [writing-mode:vertical-rl] font-pixel"
                        style={{ color: palette.fg }}
                      >
                        {shortTitle(post.title, 34)}
                      </span>
                      <span
                        className="shrink-0 pb-1.5 text-[9px] tabular-nums font-pixel"
                        style={{ color: palette.fg, opacity: 0.8 }}
                      >
                        {yearMark(post.date)}
                      </span>
                    </span>
                  </>
                )}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 outline-2 outline-offset-2 hidden group-focus-visible/spine:block"
                  style={{
                    outlineStyle: "solid",
                    outlineColor: "var(--accent-strong)",
                  }}
                />
              </button>
            );
          })}
          <span
            aria-hidden="true"
            className="ml-3 h-20 w-7 shrink-0 md:h-24"
            style={{
              background: "#4a5a48",
              boxShadow: "inset -4px 0 0 #2f3b2e, inset 0 4px 0 #6c7e68",
            }}
          />
          <span aria-hidden="true" className="w-5 shrink-0 md:w-10" />
        </div>

        <div
          aria-hidden="true"
          className="relative h-4 md:h-5"
          style={{
            background: "#6b4a2f",
            boxShadow:
              "inset 0 4px 0 #8a6340, 0 4px 0 #3b2818, 0 8px 0 rgba(0,0,0,0.4)",
          }}
        />
        <div aria-hidden="true" className="h-10 md:h-14" />
      </div>

      {flight ? (
        <motion.div
          animate={{ x: 0, y: 0, scale: 1, rotateY: 0 }}
          aria-hidden="true"
          className="pointer-events-none absolute z-30"
          initial={{
            x:
              flight.from.x +
              flight.from.w / 2 -
              (flight.to.x + flight.to.w / 2),
            y:
              flight.from.y +
              flight.from.h / 2 -
              (flight.to.y + flight.to.h / 2),
            scale: flight.from.h / flight.to.h,
            rotateY: -84,
          }}
          key={flight.key}
          onAnimationComplete={() => land(flight.post)}
          style={{
            left: flight.to.x,
            top: flight.to.y,
            width: flight.to.w,
            height: flight.to.h,
            transformPerspective: 1100,
            boxShadow: sleeveShadow,
          }}
          transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        >
          <CoverArt art={buildArt(flight.post)} />
        </motion.div>
      ) : null}
    </section>
  );
}
