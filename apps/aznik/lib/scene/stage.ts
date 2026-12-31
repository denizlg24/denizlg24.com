import * as THREE from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";

export interface Frame {
  time: number;
  delta: number;
  /** Pointer position over the page, -1 to 1. */
  pointer: THREE.Vector2;
}

export interface Actor {
  /** Returns false once nothing moves, so the stage can rest. */
  update(frame: Frame): boolean;
  resize?(aspect: number): void;
  dispose?(): void;
}

export interface Stage {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  still: boolean;
}

const MAX_PIXEL_RATIO = 2;

/** Runs a scene on a canvas while it is visible. Returns a function that ends it. */
export async function mount(
  canvas: HTMLCanvasElement,
  build: (stage: Stage) => Promise<Actor>,
): Promise<() => void> {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 200);
  const release = () => {
    scene.environment?.dispose();
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      for (const material of [object.material].flat()) material.dispose();
    });
    renderer.dispose();
  };
  const prepare = async () => {
    const light = await new HDRLoader().loadAsync("/studio.hdr");
    const filter = new THREE.PMREMGenerator(renderer);
    scene.environment = filter.fromEquirectangular(light).texture;
    light.dispose();
    filter.dispose();
    return build({ scene, camera, renderer, still });
  };
  const actor = await prepare().catch((error) => {
    release();
    throw error;
  });
  const pointer = new THREE.Vector2();
  const eased = new THREE.Vector2();
  const clock = new THREE.Timer();
  let frame = 0;
  let visible = false;

  const draw = (now: number) => {
    clock.update(now);
    const delta = Math.min(clock.getDelta(), 0.05);
    eased.lerp(pointer, 1 - Math.exp(-delta * 4));
    const moving = actor.update({
      time: still ? 0 : clock.getElapsed(),
      delta,
      pointer: eased,
    });
    renderer.render(scene, camera);
    canvas.dataset.ready = "true";
    frame = visible && moving && !still ? requestAnimationFrame(draw) : 0;
  };
  const wake = () => {
    if (!frame && visible) frame = requestAnimationFrame(draw);
  };

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    actor.resize?.(camera.aspect);
    camera.updateProjectionMatrix();
    wake();
  };
  const move = (event: PointerEvent) => {
    if (still) return;
    pointer.set(
      (event.clientX / innerWidth) * 2 - 1,
      (event.clientY / innerHeight) * 2 - 1,
    );
    wake();
  };

  const sizes = new ResizeObserver(resize);
  sizes.observe(canvas);
  const sight = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    wake();
  });
  sight.observe(canvas);
  addEventListener("pointermove", move, { passive: true });
  addEventListener("scroll", wake, { passive: true });

  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    sight.disconnect();
    removeEventListener("pointermove", move);
    removeEventListener("scroll", wake);
    actor.dispose?.();
    release();
  };
}

/** Moves the picture by a part of the canvas, right and down. */
export function shift(camera: THREE.PerspectiveCamera, x: number, y: number) {
  const width = 1000 * camera.aspect;
  camera.setViewOffset(width, 1000, -x * width, -y * 1000, width, 1000);
}

export function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function drawing(
  size: number,
  draw: (context: CanvasRenderingContext2D) => void,
  height = size,
) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas");
  draw(context);
  return canvas;
}

export function texture(canvas: HTMLCanvasElement, colour = false) {
  const map = new THREE.CanvasTexture(canvas);
  if (colour) map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}
