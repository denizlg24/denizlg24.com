"use client";

import Image from "next/image";
import Link from "next/link";
import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  BufferAttribute,
  BufferGeometry,
  PerspectiveCamera,
  Points,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from "three";
import { cn } from "@/lib/utils";

export interface MorphProject {
  id: string;
  title: string;
  subtitle: string;
  image: string;
  modelUrl?: string;
  tags: string[];
  href: string;
}

interface Grid {
  cols: number;
  rows: number;
}

interface Sample {
  positions: Float32Array;
  colors: Float32Array;
  turntable: boolean;
}

interface Stage {
  show: (project: MorphProject, next: MorphProject | null) => void;
  dispose: () => void;
}

const GRID: Grid = { cols: 144, rows: 90 };

const WORLD_W = 1.6;
const WORLD_H = 1;
const STAGGER = 0.4;
const MORPH_SECONDS = 1.3;
const AUTO_ADVANCE_MS = 6000;
const HOVER_SELECT_MS = 90;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

const sampleCache = new Map<string, Promise<Sample>>();

function optimizerUrl(src: string): string {
  return `/_next/image?url=${encodeURIComponent(src)}&w=256&q=75`;
}

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededRandom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function permutation(count: number, seed: number): Uint32Array {
  const random = seededRandom(seed);
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = order[i] ?? 0;
    order[i] = order[j] ?? 0;
    order[j] = tmp;
  }
  return order;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new window.Image();
  img.decoding = "async";
  img.src = optimizerUrl(src);
  return img.decode().then(() => img);
}

async function sampleCover(project: MorphProject): Promise<Sample> {
  const { cols, rows } = GRID;
  const img = await loadImage(project.image);
  const canvas = document.createElement("canvas");
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2d canvas unavailable");
  const scale = Math.max(cols / img.naturalWidth, rows / img.naturalHeight);
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, (cols - w) / 2, (rows - h) / 2, w, h);
  const data = ctx.getImageData(0, 0, cols, rows).data;

  const count = cols * rows;
  const cell = WORLD_H / rows;
  const order = permutation(count, hashString(project.id));
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const src = row * cols + col;
      const slot = order[src] ?? src;
      const r = (data[src * 4] ?? 0) / 255;
      const g = (data[src * 4 + 1] ?? 0) / 255;
      const b = (data[src * 4 + 2] ?? 0) / 255;
      const a = (data[src * 4 + 3] ?? 255) / 255;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const relief = Math.round((lum - 0.5) * 4) * 0.025;

      positions[slot * 3] = (col + 0.5) * cell - WORLD_W / 2;
      positions[slot * 3 + 1] = WORLD_H / 2 - (row + 0.5) * cell;
      positions[slot * 3 + 2] = relief;
      colors[slot * 4] = r;
      colors[slot * 4 + 1] = g;
      colors[slot * 4 + 2] = b;
      colors[slot * 4 + 3] = a;
    }
  }
  return { positions, colors, turntable: false };
}

async function sampleModel(
  url: string,
  project: MorphProject,
): Promise<Sample> {
  const THREE = await import("three");
  const [{ GLTFLoader }, { MeshSurfaceSampler }] = await Promise.all([
    import("three/examples/jsm/loaders/GLTFLoader.js"),
    import("three/examples/jsm/math/MeshSurfaceSampler.js"),
  ]);
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);

  const meshes: { mesh: import("three").Mesh; area: number }[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  gltf.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const position = object.geometry.getAttribute("position");
    const index = object.geometry.getIndex();
    const triangles = index ? index.count / 3 : position.count / 3;
    let area = 0;
    for (let t = 0; t < triangles; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(position, i0).applyMatrix4(object.matrixWorld);
      b.fromBufferAttribute(position, i1).applyMatrix4(object.matrixWorld);
      c.fromBufferAttribute(position, i2).applyMatrix4(object.matrixWorld);
      area += b.sub(a).cross(c.sub(a)).length() / 2;
    }
    if (area > 0) meshes.push({ mesh: object, area });
  });
  if (meshes.length === 0) throw new Error("model has no surface");

  const { cols, rows } = GRID;
  const count = cols * rows;
  const total = meshes.reduce((sum, entry) => sum + entry.area, 0);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  const normals = new Float32Array(count * 3);
  const point = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const color = new THREE.Color();
  const normalMatrix = new THREE.Matrix3();
  let written = 0;

  meshes.forEach((entry, meshIndex) => {
    const share =
      meshIndex === meshes.length - 1
        ? count - written
        : Math.round((entry.area / total) * count);
    const hasColor = entry.mesh.geometry.hasAttribute("color");
    const sampler = new MeshSurfaceSampler(entry.mesh).build();
    const material = Array.isArray(entry.mesh.material)
      ? entry.mesh.material[0]
      : entry.mesh.material;
    const base =
      material && "color" in material && material.color instanceof THREE.Color
        ? material.color
        : new THREE.Color(0.6, 0.65, 0.58);
    normalMatrix.getNormalMatrix(entry.mesh.matrixWorld);
    for (let i = 0; i < share && written < count; i++, written++) {
      if (hasColor) sampler.sample(point, normal, color);
      else sampler.sample(point, normal);
      if (!hasColor) color.copy(base);
      point.applyMatrix4(entry.mesh.matrixWorld);
      normal.applyMatrix3(normalMatrix).normalize();
      positions.set([point.x, point.y, point.z], written * 3);
      normals.set([normal.x, normal.y, normal.z], written * 3);
      colors.set([color.r, color.g, color.b, 1], written * 4);
    }
  });

  const box = new THREE.Box3().setFromArray(positions);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = Math.min(
    (WORLD_H * 0.86) / Math.max(size.y, 1e-6),
    (WORLD_W * 0.62) / Math.max(size.x, size.z, 1e-6),
  );
  const light = new THREE.Vector3(-0.4, 0.75, 0.55).normalize();
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      const j = i * 3 + k;
      positions[j] = ((positions[j] ?? 0) - center.getComponent(k)) * scale;
    }
    const lit =
      0.62 +
      0.48 *
        Math.max(
          0,
          (normals[i * 3] ?? 0) * light.x +
            (normals[i * 3 + 1] ?? 0) * light.y +
            (normals[i * 3 + 2] ?? 0) * light.z,
        );
    for (let k = 0; k < 3; k++) {
      const j = i * 4 + k;
      colors[j] = Math.min(1, (colors[j] ?? 0) * lit);
    }
  }
  return { positions, colors, turntable: true };
}

function loadSample(project: MorphProject): Promise<Sample> {
  const key = `${project.id}:${project.modelUrl || project.image}`;
  const cached = sampleCache.get(key);
  if (cached) return cached;
  const pending = project.modelUrl
    ? sampleModel(project.modelUrl, project).catch(() => sampleCover(project))
    : sampleCover(project);
  pending.catch(() => sampleCache.delete(key));
  sampleCache.set(key, pending);
  return pending;
}

function scatterCloud(
  count: number,
  seed: number,
  tint: [number, number, number],
): Sample {
  const random = seededRandom(seed);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const angle = random() * Math.PI * 2;
    const radius = Math.sqrt(random());
    positions[i * 3] = Math.cos(angle) * radius * WORLD_W * 0.55;
    positions[i * 3 + 1] = Math.sin(angle) * radius * WORLD_H * 0.55;
    positions[i * 3 + 2] = (random() - 0.5) * 0.4;
    colors[i * 4] = tint[0];
    colors[i * 4 + 1] = tint[1];
    colors[i * 4 + 2] = tint[2];
    colors[i * 4 + 3] = 0.35 + random() * 0.35;
  }
  return { positions, colors, turntable: false };
}

function resolveCssColor(
  element: Element,
  property: string,
  fallback: [number, number, number],
): [number, number, number] {
  const value = getComputedStyle(element).getPropertyValue(property).trim();
  if (!value) return fallback;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) return fallback;
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

const VERTEX_SHADER = /* glsl */ `
attribute vec3 aStart;
attribute vec3 aEnd;
attribute vec4 aColorStart;
attribute vec4 aColorEnd;
attribute vec4 aRandom;
uniform float uProgress;
uniform float uTime;
uniform float uSize;
uniform float uScale;
uniform float uBurst;
uniform float uCell;
uniform vec2 uPointer;
uniform float uPush;
uniform float uRadius;
varying vec4 vColor;

float ease(float t) {
  return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0;
}

void main() {
  float t = clamp((uProgress - aRandom.w * ${STAGGER.toFixed(2)}) / ${(1 - STAGGER).toFixed(2)}, 0.0, 1.0);
  float e = ease(t);
  vec3 pos = mix(aStart, aEnd, e);
  vec3 dir = normalize(vec3(pos.xy * 1.4, 0.35) + aRandom.xyz);
  pos += dir * sin(t * 3.14159265) * uBurst * (0.6 + aRandom.w * 0.8);

  float phase = aRandom.w * 6.2831853;
  pos.z += sin(uTime * 0.9 + phase + pos.x * 2.4) * 0.014;
  pos.xy += vec2(sin(uTime * 0.6 + phase), cos(uTime * 0.5 + phase * 1.3)) * 0.0035;

  pos.xy = (floor(pos.xy / uCell) + 0.5) * uCell;
  pos.z = floor(pos.z / (uCell * 2.0) + 0.5) * uCell * 2.0;

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  vec2 away = mv.xy - uPointer;
  float reach = smoothstep(uRadius, 0.0, length(away)) * uPush;
  if (reach > 0.0) {
    vec3 scatter = normalize(vec3(away, 0.0) + aRandom.xyz * 0.9 + vec3(0.0, 0.0, 0.0001));
    mv.xyz += scatter * reach * (0.12 + aRandom.w * 0.34);
  }
  gl_Position = projectionMatrix * mv;
  float size = uSize * uScale / -mv.z;
  gl_PointSize = ceil(size);
  vColor = mix(aColorStart, aColorEnd, e);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uTint;
varying vec4 vColor;

void main() {
  vec3 c = vColor.rgb;
  if (vColor.a < 0.5) discard;
  c = floor(c * 5.0 + 0.5) / 5.0;
  c = mix(c, uTint, 0.1);
  gl_FragColor = vec4(c, 1.0);
}
`;

async function createStage(
  host: HTMLElement,
  onFail: () => void,
): Promise<Stage> {
  const THREE = await import("three");
  const { cols, rows } = GRID;
  const count = cols * rows;
  const cell = WORLD_H / rows;

  const renderer: WebGLRenderer = new THREE.WebGLRenderer({
    antialias: false,
    alpha: true,
    powerPreference: "low-power",
  });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.setAttribute("aria-hidden", "true");
  host.appendChild(canvas);

  const tint = resolveCssColor(host, "--accent", [0.63, 0.74, 0.6]);
  const scene: Scene = new THREE.Scene();
  const camera: PerspectiveCamera = new THREE.PerspectiveCamera(
    30,
    16 / 10,
    0.1,
    10,
  );

  const initial = scatterCloud(count, hashString("pixel"), tint);
  const random = seededRandom(hashString("pixel:burst"));
  const randoms = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    randoms[i * 4] = random() * 2 - 1;
    randoms[i * 4 + 1] = random() * 2 - 1;
    randoms[i * 4 + 2] = random() * 2 - 1;
    randoms[i * 4 + 3] = random();
  }

  const geometry: BufferGeometry = new THREE.BufferGeometry();
  const startAttr: BufferAttribute = new THREE.BufferAttribute(
    initial.positions.slice(),
    3,
  );
  const endAttr: BufferAttribute = new THREE.BufferAttribute(
    initial.positions.slice(),
    3,
  );
  const colorStartAttr: BufferAttribute = new THREE.BufferAttribute(
    initial.colors.slice(),
    4,
  );
  const colorEndAttr: BufferAttribute = new THREE.BufferAttribute(
    initial.colors.slice(),
    4,
  );
  geometry.setAttribute("position", endAttr);
  geometry.setAttribute("aStart", startAttr);
  geometry.setAttribute("aEnd", endAttr);
  geometry.setAttribute("aColorStart", colorStartAttr);
  geometry.setAttribute("aColorEnd", colorEndAttr);
  geometry.setAttribute("aRandom", new THREE.BufferAttribute(randoms, 4));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2);

  const material: ShaderMaterial = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uProgress: { value: 1 },
      uTime: { value: 0 },
      uSize: { value: cell * 1.02 },
      uScale: { value: 1 },
      uBurst: { value: 0.32 },
      uCell: { value: cell },
      uTint: { value: new THREE.Color(tint[0], tint[1], tint[2]) },
      uPointer: { value: new THREE.Vector2(9, 9) },
      uPush: { value: 0 },
      uRadius: { value: 0.22 },
    },
    blending: THREE.NormalBlending,
  });

  const points: Points = new THREE.Points(geometry, material);
  scene.add(points);

  let progress = 1;
  let morphing = false;
  let running = false;
  let inView = false;
  let frame = 0;
  let last = 0;
  let elapsed = 0;
  let requestId = 0;
  let disposed = false;
  const pointer = { x: 0, y: 0 };
  const rotation = { x: 0, y: 0 };
  const cursor = { x: 9, y: 9, tx: 9, ty: 9, over: false, push: 0, speed: 0 };
  let turntable = false;
  let spin = 0;

  const uniforms = material.uniforms;
  const setUniform = (name: string, value: number) => {
    const uniform = uniforms[name];
    if (uniform) uniform.value = value;
  };

  const render = () => renderer.render(scene, camera);

  const resize = () => {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    const aspect = width / height;
    camera.aspect = aspect;
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    camera.position.z =
      Math.max(WORLD_H / 2 / tanHalf, WORLD_W / 2 / (tanHalf * aspect)) * 1.12;
    camera.updateProjectionMatrix();
    setUniform(
      "uScale",
      camera.projectionMatrix.elements[5] *
        height *
        renderer.getPixelRatio() *
        0.5,
    );
    render();
  };

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    elapsed += dt;
    if (morphing) {
      progress = Math.min(1, progress + dt / MORPH_SECONDS);
      if (progress >= 1) morphing = false;
    }
    if (turntable) spin += dt * 0.35;
    rotation.y +=
      (pointer.x * 0.22 + Math.sin(elapsed * 0.21) * 0.03 - rotation.y) * 0.05;
    rotation.x +=
      (-pointer.y * 0.14 + Math.cos(elapsed * 0.17) * 0.02 - rotation.x) * 0.05;
    points.rotation.set(rotation.x, rotation.y + spin, 0);
    cursor.x += (cursor.tx - cursor.x) * 0.18;
    cursor.y += (cursor.ty - cursor.y) * 0.18;
    cursor.speed *= 0.9;
    const target = cursor.over ? Math.min(1, 0.55 + cursor.speed * 6) : 0;
    cursor.push += (target - cursor.push) * (target > cursor.push ? 0.2 : 0.06);
    const pointerUniform = uniforms.uPointer?.value;
    if (pointerUniform instanceof THREE.Vector2)
      pointerUniform.set(cursor.x, cursor.y);
    setUniform("uPush", cursor.push);
    setUniform("uProgress", progress);
    setUniform("uTime", elapsed);
    render();
  };

  const updateRunning = () => {
    const next = inView && document.visibilityState === "visible";
    if (next === running) return;
    running = next;
    if (running) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(frame);
    }
  };

  const bake = () => {
    const start = startAttr.array;
    const end = endAttr.array;
    const colorStart = colorStartAttr.array;
    const colorEnd = colorEndAttr.array;
    for (let i = 0; i < count; i++) {
      const delay = (randoms[i * 4 + 3] ?? 0) * STAGGER;
      const e = easeInOutCubic(
        Math.min(1, Math.max(0, (progress - delay) / (1 - STAGGER))),
      );
      for (let k = 0; k < 3; k++) {
        const j = i * 3 + k;
        start[j] = (start[j] ?? 0) + ((end[j] ?? 0) - (start[j] ?? 0)) * e;
      }
      for (let k = 0; k < 4; k++) {
        const j = i * 4 + k;
        colorStart[j] =
          (colorStart[j] ?? 0) +
          ((colorEnd[j] ?? 0) - (colorStart[j] ?? 0)) * e;
      }
    }
  };

  const morphTo = (sample: Sample) => {
    if (morphing) {
      bake();
    } else {
      startAttr.array.set(endAttr.array);
      colorStartAttr.array.set(colorEndAttr.array);
    }
    endAttr.array.set(sample.positions);
    colorEndAttr.array.set(sample.colors);
    if (sample.turntable !== turntable) spin = 0;
    turntable = sample.turntable;
    startAttr.needsUpdate = true;
    endAttr.needsUpdate = true;
    colorStartAttr.needsUpdate = true;
    colorEndAttr.needsUpdate = true;
    progress = 0;
    morphing = true;
    if (!running) {
      progress = 1;
      morphing = false;
      setUniform("uProgress", 1);
      render();
    }
  };

  const onPointerMove = (event: globalThis.PointerEvent) => {
    if (event.pointerType === "touch") return;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0) return;
    const nx = (event.clientX - (rect.left + rect.width / 2)) / rect.width;
    const ny = (event.clientY - (rect.top + rect.height / 2)) / rect.height;
    pointer.x = Math.max(-1, Math.min(1, nx * 1.4));
    pointer.y = Math.max(-1, Math.min(1, ny * 1.4));
    cursor.over = Math.abs(nx) <= 0.5 && Math.abs(ny) <= 0.5;
    const halfH = Math.tan((camera.fov * Math.PI) / 360) * camera.position.z;
    const tx = nx * 2 * halfH * camera.aspect;
    const ty = -ny * 2 * halfH;
    cursor.speed += Math.hypot(tx - cursor.tx, ty - cursor.ty);
    cursor.tx = tx;
    cursor.ty = ty;
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    onFail();
  };

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);
  const intersectionObserver = new IntersectionObserver(
    ([entry]) => {
      inView = entry?.isIntersecting ?? false;
      updateRunning();
    },
    { rootMargin: "100px" },
  );
  intersectionObserver.observe(host);
  document.addEventListener("visibilitychange", updateRunning);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  canvas.addEventListener("webglcontextlost", onContextLost);
  resize();

  return {
    show(project, next) {
      const id = ++requestId;
      loadSample(project)
        .then((sample) => {
          if (!disposed && id === requestId) morphTo(sample);
        })
        .catch(() => {
          if (!disposed && id === requestId)
            morphTo(scatterCloud(count, hashString(project.id), tint));
        })
        .finally(() => {
          if (next && !disposed) loadSample(next).catch(() => {});
        });
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      document.removeEventListener("visibilitychange", updateRunning);
      window.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

let webglSupport: boolean | null = null;

function supportsWebGL(): boolean {
  if (webglSupport !== null) return webglSupport;
  try {
    const canvas = document.createElement("canvas");
    webglSupport = Boolean(
      canvas.getContext("webgl2") ?? canvas.getContext("webgl"),
    );
  } catch {
    webglSupport = false;
  }
  return webglSupport;
}

function subscribeReducedMotion(callback: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

const noopSubscribe = () => () => {};
const getReducedMotion = () => window.matchMedia(REDUCED_MOTION_QUERY).matches;
const getTrue = () => true;
const getFalse = () => false;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

const LABEL = "text-[11px] uppercase tracking-[0.08em] text-muted-foreground";
const FOCUS_RING =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

export function ParticleMorph({
  projects,
  className,
}: {
  projects: MorphProject[];
  className?: string;
}) {
  const count = projects.length;
  const [selected, setSelected] = useState(0);
  const [previous, setPrevious] = useState<number | null>(null);
  const [glFailed, setGlFailed] = useState(false);
  const [inView, setInView] = useState(false);
  const [docVisible, setDocVisible] = useState(true);
  const [hovering, setHovering] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);

  const hydrated = useSyncExternalStore(noopSubscribe, getTrue, getFalse);
  const webgl = useSyncExternalStore(noopSubscribe, supportsWebGL, getFalse);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotion,
    getFalse,
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const currentRef = useRef<{
    project: MorphProject;
    next: MorphProject | null;
  } | null>(null);
  const itemRefs = useRef<(HTMLAnchorElement | null)[]>([]);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerTypeRef = useRef<string | null>(null);

  const index = count === 0 ? 0 : Math.min(selected, count - 1);
  const current = projects[index];
  const nextProject =
    count > 1 ? (projects[(index + 1) % count] ?? null) : null;
  const mode: "pending" | "gl" | "static" = !hydrated
    ? "pending"
    : reducedMotion || !webgl || glFailed
      ? "static"
      : "gl";

  const select = (target: number) => {
    if (target === index || target < 0 || target >= count) return;
    setPrevious(index);
    setSelected(target);
  };

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry?.isIntersecting ?? false),
      { threshold: 0.35 },
    );
    observer.observe(el);
    const onVisibility = () =>
      setDocVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [count]);

  useEffect(() => {
    const host = hostRef.current;
    if (mode !== "gl" || !host) return;
    let disposed = false;
    createStage(host, () => setGlFailed(true))
      .then((stage) => {
        if (disposed) {
          stage.dispose();
          return;
        }
        stageRef.current = stage;
        const latest = currentRef.current;
        if (latest) stage.show(latest.project, latest.next);
      })
      .catch(() => {
        if (!disposed) setGlFailed(true);
      });
    return () => {
      disposed = true;
      stageRef.current?.dispose();
      stageRef.current = null;
    };
  }, [mode]);

  useEffect(() => {
    if (!current) return;
    currentRef.current = { project: current, next: nextProject };
    stageRef.current?.show(current, nextProject);
  }, [current, nextProject]);

  useEffect(() => {
    if (
      count < 2 ||
      reducedMotion ||
      !inView ||
      !docVisible ||
      hovering ||
      focusWithin
    )
      return;
    const timer = setTimeout(() => {
      setPrevious(index);
      setSelected((index + 1) % count);
    }, AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [count, reducedMotion, inView, docVisible, hovering, focusWithin, index]);

  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );

  if (!current) return null;

  const clearHoverTimer = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };

  const onItemPointerEnter = (event: PointerEvent, target: number) => {
    if (event.pointerType !== "mouse") return;
    clearHoverTimer();
    hoverTimer.current = setTimeout(() => select(target), HOVER_SELECT_MS);
  };

  const onItemClick = (event: MouseEvent, target: number) => {
    const pointerType = pointerTypeRef.current;
    pointerTypeRef.current = null;
    if (target !== index && pointerType !== null && pointerType !== "mouse") {
      event.preventDefault();
      select(target);
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    const moves: Record<string, number> = {
      ArrowDown: (index + 1) % count,
      ArrowUp: (index - 1 + count) % count,
      Home: 0,
      End: count - 1,
    };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(target);
    itemRefs.current[target]?.focus();
  };

  const onRootBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next))
      setFocusWithin(false);
  };

  const staticIndices = [
    ...new Set(
      [previous, index, nextProject ? (index + 1) % count : null].filter(
        (value): value is number => value !== null && value < count,
      ),
    ),
  ];

  return (
    <div
      ref={rootRef}
      className={cn(
        "grid gap-10 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:gap-14",
        className,
      )}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHovering(true);
      }}
      onPointerLeave={() => setHovering(false)}
      onFocus={() => setFocusWithin(true)}
      onBlur={onRootBlur}
    >
      <figure className="min-w-0">
        <div
          role="img"
          aria-label={current.title}
          className="relative aspect-[16/10] w-full overflow-hidden"
        >
          {mode === "gl" ? (
            <div ref={hostRef} className="absolute inset-0" />
          ) : null}
          {mode === "static"
            ? staticIndices.map((i) => {
                const project = projects[i];
                if (!project) return null;
                return (
                  <Image
                    key={project.id}
                    src={project.image}
                    alt=""
                    fill
                    sizes="(min-width: 1024px) 60vw, 100vw"
                    className={cn(
                      "object-cover transition-opacity duration-700 ease-out motion-reduce:duration-300 [image-rendering:pixelated]",
                      i === index ? "opacity-100" : "opacity-0",
                    )}
                  />
                );
              })
            : null}
          <Link
            href={current.href}
            tabIndex={-1}
            aria-hidden
            className="absolute inset-0"
          />
        </div>

        <figcaption className="mt-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
          <div className="min-w-0 max-w-2xl">
            <p className={cn(LABEL, "tabular-nums")}>
              {pad(index + 1)} / {pad(count)}
            </p>
            <p className="mt-2 font-calistoga text-3xl leading-[1.05] text-foreground break-words sm:text-4xl lg:text-5xl">
              {current.title}
            </p>
            <p className="mt-3 text-pretty text-muted-foreground">
              {current.subtitle}
            </p>
          </div>
          <Link
            href={current.href}
            className={cn(
              LABEL,
              FOCUS_RING,
              "shrink-0 border-b border-border pb-1 text-foreground transition-colors hover:border-foreground",
            )}
          >
            Open <span className="sr-only">{current.title}</span>
            <span aria-hidden> →</span>
          </Link>
        </figcaption>
      </figure>

      <ol
        aria-label="Projects"
        className="min-w-0 self-start border-t border-border"
        onKeyDown={onListKeyDown}
      >
        {projects.map((project, i) => {
          const active = i === index;
          return (
            <li key={project.id} className="border-b border-border">
              <Link
                ref={(node) => {
                  itemRefs.current[i] = node;
                }}
                href={project.href}
                aria-current={active ? "true" : undefined}
                onPointerEnter={(event) => onItemPointerEnter(event, i)}
                onPointerLeave={clearHoverTimer}
                onPointerDown={(event) => {
                  pointerTypeRef.current = event.pointerType;
                }}
                onClick={(event) => onItemClick(event, i)}
                onFocus={() => select(i)}
                className={cn(
                  FOCUS_RING,
                  "group grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3 py-4 focus-visible:outline-offset-0",
                )}
              >
                <span
                  className={cn(
                    LABEL,
                    "pt-1 tabular-nums transition-colors",
                    active && "text-foreground",
                  )}
                >
                  {pad(i + 1)}
                </span>
                <span className="min-w-0">
                  <span
                    className={cn(
                      "block truncate transition-colors",
                      "font-pixel text-base",
                      active
                        ? "text-foreground"
                        : "text-muted-foreground group-hover:text-foreground",
                    )}
                  >
                    {project.title}
                  </span>
                  <span className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                    {project.subtitle}
                  </span>
                  {project.tags.length > 0 ? (
                    <span className={cn(LABEL, "mt-2 block truncate")}>
                      {project.tags.join(" · ")}
                    </span>
                  ) : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
