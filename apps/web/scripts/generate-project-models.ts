/**
 * Writes the seed GLBs the projects index forms its particles from:
 * `bun scripts/generate-project-models.ts` → public/models/projects/*.glb.
 * Each model is built from three.js primitives and written with vertex
 * colours only, which is all the particle sampler reads.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const OUT = join(import.meta.dir, "..", "public", "models", "projects");

function part(
  geometry: THREE.BufferGeometry,
  color: string,
  transform?: (m: THREE.Matrix4) => void,
) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  g.deleteAttribute("uv");
  if (transform) {
    const m = new THREE.Matrix4();
    transform(m);
    g.applyMatrix4(m);
  }
  const c = new THREE.Color(color);
  const count = g.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

const at =
  (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, s = 1) =>
  (m: THREE.Matrix4) =>
    m.compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
      new THREE.Vector3(s, s, s),
    );

function fit(geometry: THREE.BufferGeometry) {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox ?? new THREE.Box3();
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = 2 / Math.max(size.x, size.y, size.z);
  geometry.translate(-center.x, -center.y, -center.z);
  geometry.scale(scale, scale, scale);
  geometry.computeVertexNormals();
  return geometry;
}

function merge(parts: THREE.BufferGeometry[]) {
  const merged = mergeGeometries(parts);
  if (!merged) throw new Error("merge failed");
  return fit(merged);
}

function heart() {
  const s = new THREE.Shape();
  s.moveTo(0, -1);
  s.bezierCurveTo(-0.2, -0.75, -1.2, -0.3, -1.1, 0.35);
  s.bezierCurveTo(-1.0, 0.95, -0.25, 1.05, 0, 0.55);
  s.bezierCurveTo(0.25, 1.05, 1.0, 0.95, 1.1, 0.35);
  s.bezierCurveTo(1.2, -0.3, 0.2, -0.75, 0, -1);
  const body = new THREE.ExtrudeGeometry(s, {
    depth: 0.35,
    bevelEnabled: true,
    bevelThickness: 0.18,
    bevelSize: 0.12,
    bevelSegments: 6,
    curveSegments: 32,
  });
  return merge([
    part(body, "#c4553f"),
    part(
      new THREE.BoxGeometry(0.5, 0.14, 0.1),
      "#f1e6c2",
      at(0.42, 0.42, 0.62),
    ),
    part(
      new THREE.BoxGeometry(0.14, 0.5, 0.1),
      "#f1e6c2",
      at(0.42, 0.42, 0.62),
    ),
  ]);
}

function house() {
  const roof = new THREE.CylinderGeometry(0, 1.55, 1, 4, 1);
  return merge([
    part(new THREE.BoxGeometry(2, 1.3, 1.6), "#efe6cf", at(0, 0.65, 0)),
    part(roof, "#8a4b32", at(0, 1.8, 0, 0, Math.PI / 4)),
    part(new THREE.BoxGeometry(0.4, 0.75, 0.05), "#5b3b26", at(0, 0.38, 0.81)),
    part(
      new THREE.BoxGeometry(0.42, 0.36, 0.05),
      "#e5c07b",
      at(-0.6, 0.8, 0.81),
    ),
    part(
      new THREE.BoxGeometry(0.42, 0.36, 0.05),
      "#e5c07b",
      at(0.6, 0.8, 0.81),
    ),
    part(
      new THREE.BoxGeometry(0.28, 0.7, 0.28),
      "#6f6a62",
      at(0.6, 2.05, -0.2),
    ),
    part(new THREE.BoxGeometry(3, 0.08, 2.4), "#6f8a4f", at(0, -0.04, 0)),
  ]);
}

function cloudServer() {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    parts.push(
      part(new THREE.BoxGeometry(1.6, 0.42, 1.1), "#2f3a33", at(0, i * 0.5, 0)),
    );
    for (let k = 0; k < 3; k++) {
      parts.push(
        part(
          new THREE.BoxGeometry(0.08, 0.08, 0.04),
          k === 0 ? "#6ccf95" : "#a1bc98",
          at(-0.6 + k * 0.16, i * 0.5, 0.56),
        ),
      );
    }
    parts.push(
      part(
        new THREE.BoxGeometry(0.7, 0.05, 0.04),
        "#536150",
        at(0.35, i * 0.5, 0.56),
      ),
    );
  }
  const puffs: [number, number, number, number][] = [
    [0, 2.2, 0, 0.55],
    [-0.55, 2.0, 0.05, 0.42],
    [0.55, 2.0, 0, 0.45],
    [-0.25, 2.45, -0.1, 0.4],
    [0.3, 2.45, 0.05, 0.38],
  ];
  for (const [x, y, z, r] of puffs) {
    parts.push(
      part(new THREE.SphereGeometry(r, 28, 18), "#f4f2ea", at(x, y, z)),
    );
  }
  return merge(parts);
}

function rocket() {
  const profile = [
    new THREE.Vector2(0, -1.1),
    new THREE.Vector2(0.42, -1.05),
    new THREE.Vector2(0.5, -0.6),
    new THREE.Vector2(0.52, 0.3),
    new THREE.Vector2(0.45, 0.8),
    new THREE.Vector2(0.28, 1.15),
    new THREE.Vector2(0, 1.4),
  ];
  const fin = new THREE.Shape();
  fin.moveTo(0, 0);
  fin.lineTo(0.55, -0.35);
  fin.lineTo(0.55, -0.75);
  fin.lineTo(0, -0.4);
  const finGeo = new THREE.ExtrudeGeometry(fin, {
    depth: 0.07,
    bevelEnabled: false,
  });
  const parts = [
    part(new THREE.LatheGeometry(profile, 40), "#efe6cf"),
    part(
      new THREE.CylinderGeometry(0.29, 0.46, 0.4, 40),
      "#c4553f",
      at(0, 0.95, 0),
    ),
    part(
      new THREE.TorusGeometry(0.17, 0.05, 12, 32),
      "#536150",
      at(0, 0.25, 0.5),
    ),
    part(new THREE.CircleGeometry(0.15, 32), "#7ea2c8", at(0, 0.25, 0.52)),
    part(
      new THREE.ConeGeometry(0.3, 0.7, 24),
      "#ffb347",
      at(0, -1.45, 0, Math.PI),
    ),
  ];
  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2;
    parts.push(
      part(finGeo.clone(), "#c4553f", (m) => {
        const r = new THREE.Matrix4().makeRotationY(angle);
        const t = new THREE.Matrix4().makeTranslation(0.45, -0.45, -0.035);
        m.multiplyMatrices(r, t);
      }),
    );
  }
  return merge(parts);
}

function qrBlock() {
  const n = 21;
  const parts: THREE.BufferGeometry[] = [
    part(new THREE.BoxGeometry(n + 2, 0.6, n + 2), "#f4f2ea", at(0, -0.3, 0)),
  ];
  const finder = (x: number, y: number, ox: number, oy: number) => {
    const dx = x - ox;
    const dy = y - oy;
    if (dx < 0 || dy < 0 || dx > 6 || dy > 6) return null;
    const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
    return ring !== 2;
  };
  let seed = 7;
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const f =
        finder(x, y, 0, 0) ?? finder(x, y, n - 7, 0) ?? finder(x, y, 0, n - 7);
      const on = f ?? next() < 0.48;
      if (!on) continue;
      const h = f === null ? 0.6 + next() * 0.9 : 0.8;
      parts.push(
        part(
          new THREE.BoxGeometry(0.92, h, 0.92),
          f === null ? "#303630" : "#174e3a",
          at(x - (n - 1) / 2, h / 2, y - (n - 1) / 2),
        ),
      );
    }
  }
  const merged = merge(parts);
  merged.rotateX(0.9);
  return merged;
}

function key() {
  return merge([
    part(
      new THREE.TorusGeometry(0.45, 0.14, 20, 48),
      "#c8a24a",
      at(-1.05, 0, 0),
    ),
    part(
      new THREE.CylinderGeometry(0.1, 0.1, 1.9, 24),
      "#c8a24a",
      at(0.35, 0, 0, 0, 0, Math.PI / 2),
    ),
    part(new THREE.BoxGeometry(0.12, 0.32, 0.12), "#b38f3c", at(1.0, -0.2, 0)),
    part(
      new THREE.BoxGeometry(0.12, 0.22, 0.12),
      "#b38f3c",
      at(0.78, -0.15, 0),
    ),
    part(new THREE.BoxGeometry(0.12, 0.4, 0.12), "#b38f3c", at(1.2, -0.24, 0)),
    part(
      new THREE.TorusGeometry(0.2, 0.05, 12, 32),
      "#a1bc98",
      at(-1.05, 0, 0),
    ),
  ]);
}

function padlock() {
  const shackle = new THREE.TorusGeometry(0.62, 0.13, 20, 48, Math.PI);
  return merge([
    part(shackle, "#b7bdb6", at(0, 0.55, 0)),
    part(
      new THREE.CylinderGeometry(0.13, 0.13, 0.35, 20),
      "#b7bdb6",
      at(-0.62, 0.38, 0),
    ),
    part(
      new THREE.CylinderGeometry(0.13, 0.13, 0.35, 20),
      "#b7bdb6",
      at(0.62, 0.38, 0),
    ),
    part(new THREE.BoxGeometry(1.8, 1.4, 0.7), "#e5c07b", at(0, -0.5, 0)),
    part(
      new THREE.CylinderGeometry(0.14, 0.14, 0.08, 24),
      "#303630",
      at(0, -0.35, 0.36, Math.PI / 2),
    ),
    part(new THREE.BoxGeometry(0.1, 0.35, 0.08), "#303630", at(0, -0.6, 0.36)),
  ]);
}

function chain() {
  const link = new THREE.TorusGeometry(0.5, 0.13, 18, 48);
  link.scale(1.35, 0.8, 1);
  return merge([
    part(link.clone(), "#a1bc98", at(-1.05, 0, 0)),
    part(link.clone(), "#536150", at(0, 0, 0, Math.PI / 2)),
    part(link.clone(), "#a1bc98", at(1.05, 0, 0)),
  ]);
}

function toGlb(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const color = geometry.getAttribute("color");
  const count = position.count;
  const arrays = [position, normal, color].map(
    (attr) => new Float32Array(attr.array),
  );
  const stride = count * 12;
  const bin = new Uint8Array(stride * 3);
  arrays.forEach((array, i) => {
    bin.set(new Uint8Array(array.buffer), i * stride);
  });
  geometry.computeBoundingBox();
  const box = geometry.boundingBox ?? new THREE.Box3();
  const json = {
    asset: { version: "2.0", generator: "denizlg24 generate-project-models" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, material: 0 },
        ],
      },
    ],
    materials: [
      {
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0,
          roughnessFactor: 0.85,
        },
      },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [0, 1, 2].map((i) => ({
      buffer: 0,
      byteOffset: i * stride,
      byteLength: stride,
      target: 34962,
    })),
    accessors: [0, 1, 2].map((i) => ({
      bufferView: i,
      componentType: 5126,
      count,
      type: "VEC3",
      ...(i === 0 ? { min: box.min.toArray(), max: box.max.toArray() } : {}),
    })),
  };
  const pad = (n: number) => (4 - (n % 4)) % 4;
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  jsonBytes = new Uint8Array([
    ...jsonBytes,
    ...new Array(pad(jsonBytes.length)).fill(0x20),
  ]);
  const binPadded = new Uint8Array(bin.length + pad(bin.length));
  binPadded.set(bin);
  const total = 12 + 8 + jsonBytes.length + 8 + binPadded.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const binStart = 20 + jsonBytes.length;
  view.setUint32(binStart, binPadded.length, true);
  view.setUint32(binStart + 4, 0x004e4942, true);
  out.set(binPadded, binStart + 8);
  return out;
}

const models: Record<string, () => THREE.BufferGeometry> = {
  heart,
  house,
  "cloud-server": cloudServer,
  rocket,
  "qr-block": qrBlock,
  key,
  padlock,
  chain,
};

mkdirSync(OUT, { recursive: true });
for (const [name, build] of Object.entries(models)) {
  const glb = toGlb(build());
  writeFileSync(join(OUT, `${name}.glb`), glb);
  console.log(`${name}.glb ${(glb.byteLength / 1024).toFixed(0)} KB`);
}
