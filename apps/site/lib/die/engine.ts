import {
  isPortrait,
  type Pose,
  pickDie,
  poseAlong,
  projectDie,
  type Viewport,
} from "./camera";
import {
  blockAt,
  blockName,
  findBlock,
  outside,
  type PlacedBlock,
  route,
} from "./layout";
import { createDieRenderer, type DieRenderer, LEGIBLE } from "./renderer";
import { projectOf } from "./stops";
import type { DieTextures, NamePlate } from "./texture";
import type { TextureRequest } from "./texture.worker";

export interface DieStop {
  pose: Pose;
  portrait: Pose;
  lit: readonly PlacedBlock[];
  /** The die runs under the caption here and fades out beside it. */
  bleeds?: boolean;
}

export interface DieElements {
  canvas: HTMLCanvasElement;
  traces: SVGSVGElement;
  label: HTMLElement;
  /** Its scroll position picks the stop. */
  track: HTMLElement;
}

export interface DieEvents {
  onReady: () => void;
  /** A block that belongs to a project was clicked. */
  onOpen: (projectId: string) => void;
}

const FONT_URL = "/die/saira-condensed-600.woff2";
const MAX_DENSITY = 2;
/** Past the die on either side. */
const SWEEP_FROM = -1.3;
const SWEEP_TO = 1.3;
const SWEEP_MS = 1_800;
const SETTLE_MS = 140;
const SLOW_FRAME_MS = 24;

function loadTexture(
  size: number,
  blocks: PlacedBlock[],
): Promise<DieTextures | null> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./texture.worker.ts", import.meta.url), {
      type: "module",
    });
    const finish = (textures: DieTextures | null) => {
      worker.terminate();
      resolve(textures);
    };
    worker.onmessage = (event: MessageEvent<DieTextures | null>) =>
      finish(event.data);
    worker.onerror = () => finish(null);
    const request: TextureRequest = {
      size,
      blocks,
      fontUrl: new URL(FONT_URL, location.href).href,
    };
    worker.postMessage(request);
  });
}

const approach = (from: number, to: number, elapsed: number, ms: number) =>
  to + (from - to) * Math.exp(-elapsed / ms);

export function mountDie(
  elements: DieElements,
  blocks: PlacedBlock[],
  stops: readonly DieStop[],
  { onReady, onOpen }: DieEvents,
): () => void {
  const { canvas, traces, label, track } = elements;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const abort = new AbortController();
  const { signal } = abort;

  let renderer: DieRenderer | null = null;
  let plates: readonly NamePlate[] = [];
  let viewport: Viewport = { width: 1, height: 1 };
  let position = 0;
  let wanted = 0;
  let light: [number, number] = [0, 0];
  let wantedLight: [number, number] = [0, 0];
  let held: [number, number] = [0, 0];
  let sweepStart = Number.NaN;
  let dim = 0;
  let lit: readonly PlacedBlock[] = [];
  let hovered: PlacedBlock | null = null;
  let related: readonly PlacedBlock[] = [];
  let drag: {
    x: number;
    y: number;
    light: [number, number];
    moved: boolean;
  } | null = null;
  let frame = 0;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let density = 1;
  let slow = 0;
  let visible = true;
  let pose = stops[0]?.pose;

  const poses = () =>
    stops.map((stop) => (isPortrait(viewport) ? stop.portrait : stop.pose));

  function measure() {
    const { clientWidth: width, clientHeight: height } = canvas;
    viewport = { width, height };
    traces.setAttribute("viewBox", `0 0 ${width} ${height}`);
    readScroll();
    wake();
  }

  function readScroll() {
    const step = track.clientHeight / stops.length;
    const scrolled = -track.getBoundingClientRect().top;
    // No height yet, as before layout: NaN here would stick in the easing.
    if (step === 0) return;
    wanted = Math.min(stops.length - 1, Math.max(0, scrolled / step));
  }

  function resize(scale: number) {
    const ratio = Math.min(devicePixelRatio, MAX_DENSITY) * scale;
    const width = Math.round(viewport.width * ratio);
    const height = Math.round(viewport.height * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  function currentLit(): readonly PlacedBlock[] {
    if (hovered) return related;
    return stops[Math.round(position)]?.lit ?? [];
  }

  function tick(now: number) {
    frame = 0;
    if (!renderer || !visible || signal.aborted) return;
    if (viewport.width === 0 || viewport.height === 0) return;
    const elapsed = last === 0 ? 16 : Math.min(64, now - last);
    if (last !== 0 && density > 0.6) {
      slow = now - last > SLOW_FRAME_MS ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 6) {
        density = Math.max(0.6, density - 0.2);
        slow = 0;
      }
    }
    last = now;

    const jump = calm.matches;
    position = jump
      ? Math.round(wanted)
      : approach(position, wanted, elapsed, 90);
    light = jump
      ? wantedLight
      : [
          approach(light[0], wantedLight[0], elapsed, 110),
          approach(light[1], wantedLight[1], elapsed, 110),
        ];
    const next = currentLit();
    const wantedDim = next.length > 0 ? (hovered ? 0.62 : 0.72) : 0;
    if (next !== lit && (next.length > 0 || dim < 0.02)) {
      lit = next;
      drawTraces();
    }
    dim = jump ? wantedDim : approach(dim, wantedDim, elapsed, 130);

    const swept = (now - sweepStart) / SWEEP_MS;
    const sweeping = swept >= 0 && swept < 1;
    pose = poseAlong(poses(), position);
    paint(false, sweeping ? SWEEP_FROM + (SWEEP_TO - SWEEP_FROM) * swept : 9);

    const moving =
      sweeping ||
      Math.abs(position - wanted) > 0.0005 ||
      Math.abs(light[0] - wantedLight[0]) > 0.002 ||
      Math.abs(light[1] - wantedLight[1]) > 0.002 ||
      Math.abs(dim - wantedDim) > 0.004;
    if (moving) {
      wake();
    } else {
      last = 0;
      clearTimeout(settle);
      settle = setTimeout(() => paint(true, 9), SETTLE_MS);
    }
  }

  function paint(fine: boolean, sweep: number) {
    if (!renderer || !pose || signal.aborted) return;
    resize(fine ? 1 : density);
    renderer.draw({ pose, light, sweep, lit, dim, fine }, viewport);
    fadeEdge();
    placeTraces();
    placeLabel();
  }

  function wake() {
    clearTimeout(settle);
    if (frame === 0 && renderer && visible) frame = requestAnimationFrame(tick);
  }

  // Traces: one path per dependency between lit blocks, reprojected each frame.
  let routes: { points: [number, number][]; paths: SVGPathElement[] }[] = [];

  function drawTraces() {
    const shown = new Map(lit.map((block) => [block.path, block]));
    routes = [];
    traces.replaceChildren();
    for (const from of lit) {
      for (const path of from.uses) {
        const to = shown.get(path);
        if (!to || (hovered && from !== hovered && to !== hovered)) continue;
        const paths = ["casing", "wire", "pulse"].map((name) => {
          const element = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "path",
          );
          element.setAttribute("class", name);
          element.setAttribute("pathLength", "100");
          return element;
        });
        traces.append(...paths);
        routes.push({ points: route(from, to, plates), paths });
      }
    }
  }

  function fadeEdge() {
    const from = Math.floor(position);
    const amount = (index: number) => (stops[index]?.bleeds ? 1 : 0);
    const share = position - from;
    const fade = amount(from) * (1 - share) + amount(from + 1) * share;
    const { style } = canvas.parentElement ?? canvas;
    style.setProperty("--fade", fade.toFixed(3));
    // Upright, the captions after the first take the lower half of the screen.
    const first = stops[0]?.portrait.shift[1] ?? 0;
    style.setProperty(
      "--floor",
      (first > 0 ? 1 : Math.min(1, position)).toFixed(3),
    );
  }

  function placeTraces() {
    traces.style.opacity = String(Math.min(1, dim * 1.6));
    if (routes.length === 0) return;
    const shown = plates.filter(isLegible);
    for (const { points, paths } of routes) {
      // Traces run under the names.
      const d = outside(points, shown)
        .map((stretch) =>
          stretch
            .map(([u, v]) => pose && projectDie(pose, viewport, u, v))
            .filter((point) => point !== null && point !== undefined)
            .map(
              (point, index) =>
                `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
            )
            .join(""),
        )
        .join("");
      for (const path of paths) path.setAttribute("d", d);
    }
  }

  /** As the shader decides whether to draw the name. */
  function isLegible({ x, y, h, fontSize }: NamePlate): boolean {
    if (!pose) return false;
    const top = projectDie(pose, viewport, x, y);
    const bottom = projectDie(pose, viewport, x, y + h);
    if (!top || !bottom) return false;
    const scale = Math.hypot(top.x - bottom.x, top.y - bottom.y) / h;
    return fontSize * scale * (canvas.height / viewport.height) > LEGIBLE;
  }

  function placeLabel() {
    if (!hovered || !pose) {
      label.hidden = true;
      return;
    }
    const point = projectDie(
      pose,
      viewport,
      hovered.x + hovered.w / 2,
      hovered.y,
    );
    label.hidden = point === null;
    if (!point) return;
    const x = Math.min(
      viewport.width - label.offsetWidth / 2 - 12,
      Math.max(label.offsetWidth / 2 + 12, point.x),
    );
    const y = Math.max(label.offsetHeight + 12, point.y - 10);
    label.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }

  function hover(block: PlacedBlock | null) {
    if (block === hovered) return;
    hovered = block;
    canvas.style.cursor = block && projectOf(block.path) ? "pointer" : "";
    related = block ? [block, ...relatedTo(block, blocks)] : [];
    if (block) {
      const name = document.createElement("b");
      name.textContent = blockName(block.path);
      label.replaceChildren(name, ` ${block.lines.toLocaleString("en")} lines`);
    }
    wake();
  }

  function pickAt(event: PointerEvent): PlacedBlock | null {
    if (!pose) return null;
    const box = canvas.getBoundingClientRect();
    const hit = pickDie(
      pose,
      viewport,
      event.clientX - box.left,
      event.clientY - box.top,
    );
    return hit ? (blockAt(blocks, hit.u, hit.v) ?? null) : null;
  }

  const limit = (value: number) => Math.max(-1, Math.min(1, value));

  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0) return;
      drag = { x: event.clientX, y: event.clientY, light: held, moved: false };
      canvas.setPointerCapture(event.pointerId);
      canvas.dataset.dragging = "";
      if (event.pointerType !== "mouse") hover(pickAt(event));
    },
    { signal },
  );
  canvas.addEventListener(
    "pointermove",
    (event) => {
      if (drag) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 4) {
          drag.moved = true;
        }
        held = [
          limit(
            drag.light[0] + ((event.clientX - drag.x) / viewport.width) * 2.4,
          ),
          limit(
            drag.light[1] - ((event.clientY - drag.y) / viewport.height) * 2.4,
          ),
        ];
        wantedLight = held;
        if (event.pointerType === "mouse") hover(null);
      } else if (event.pointerType === "mouse") {
        hover(pickAt(event));
        wantedLight = [
          limit(held[0] + (event.clientX / viewport.width - 0.5) * 0.16),
          limit(held[1] - (event.clientY / viewport.height - 0.5) * 0.16),
        ];
      }
      wake();
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerup",
    (event) => {
      const block = drag && !drag.moved ? pickAt(event) : null;
      const project = block && projectOf(block.path);
      // A tap only names the block: touch has no hover to do it.
      if (project && event.pointerType === "mouse") onOpen(project);
    },
    { signal },
  );
  const release = () => {
    drag = null;
    delete canvas.dataset.dragging;
  };
  canvas.addEventListener("pointerup", release, { signal });
  canvas.addEventListener("pointercancel", release, { signal });
  canvas.addEventListener("pointerleave", () => hover(null), { signal });

  addEventListener(
    "scroll",
    () => {
      readScroll();
      hover(null);
      wake();
    },
    { passive: true, signal },
  );
  calm.addEventListener("change", wake, { signal });
  canvas.addEventListener(
    "webglcontextlost",
    () => {
      renderer = null;
      canvas.dataset.lost = "";
    },
    { signal },
  );

  const resizing = new ResizeObserver(measure);
  resizing.observe(canvas);
  const watching = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    last = 0;
    wake();
  });
  watching.observe(canvas);

  const small =
    Math.min(screen.width, screen.height) < 700 &&
    matchMedia("(pointer: coarse)").matches;
  loadTexture(small ? 2048 : 4096, blocks).then((textures) => {
    if (!textures) return;
    if (signal.aborted) {
      textures.layers.close();
      textures.labels.close();
      return;
    }
    plates = textures.plates;
    renderer = createDieRenderer(canvas, textures);
    if (!renderer) return;
    measure();
    position = wanted;
    if (!calm.matches && wanted < 0.2) {
      sweepStart = performance.now() + 250;
      setTimeout(wake, 260);
    }
    wake();
    requestAnimationFrame(() => requestAnimationFrame(onReady));
  });

  return () => {
    abort.abort();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    resizing.disconnect();
    watching.disconnect();
    renderer?.dispose();
  };
}

/** What the block depends on and what depends on it. */
function relatedTo(
  block: PlacedBlock,
  blocks: readonly PlacedBlock[],
): PlacedBlock[] {
  return [
    ...block.uses
      .map((path) => findBlock(path, blocks))
      .filter((other) => other !== undefined),
    ...blocks.filter((other) => other.uses.includes(block.path)),
  ];
}
