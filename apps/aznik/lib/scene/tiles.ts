import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import {
  type Actor,
  drawing,
  random,
  type Stage,
  shift,
  texture,
} from "./stage";

const COLUMNS = 14;
const COUNT = COLUMNS * COLUMNS;
const PITCH = 1.03;
const HALF = (COLUMNS * PITCH) / 2;
const BOARD = HALF + 3.9;
const THICK = 0.13;
const TILE = 384;
const SHEET_COLUMNS = 8;
/** The photographs: seven originals of the Sintra motif, then the Belém figures. */
const PATTERN = 7;
const FIGURES = 39;
const HOLD = 5.5;
const SPREAD = 2.6;
const TURN = 0.95;

async function photographs() {
  const image = new Image();
  image.src = "/tiles/azulejos.webp";
  await image.decode();
  const layers = PATTERN + FIGURES;
  const bytes = new Uint8Array(TILE * TILE * 4 * layers);
  drawing(TILE, (context) => {
    for (let n = 0; n < layers; n++) {
      context.drawImage(
        image,
        (n % SHEET_COLUMNS) * TILE,
        Math.floor(n / SHEET_COLUMNS) * TILE,
        TILE,
        TILE,
        0,
        0,
        TILE,
        TILE,
      );
      bytes.set(
        context.getImageData(0, 0, TILE, TILE).data,
        n * TILE * TILE * 4,
      );
    }
  });
  const map = new THREE.DataArrayTexture(bytes, TILE, TILE, layers);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 8;
  map.needsUpdate = true;
  return map;
}

/** The uneven surface of hand-poured glaze, as a tileable normal map. */
function glaze() {
  const size = 256;
  const next = random(5);
  const waves = Array.from({ length: 26 }, () => ({
    x: Math.round((next() - 0.5) * 14),
    y: Math.round((next() - 0.5) * 14),
    phase: next() * Math.PI * 2,
    size: 0.4 + next(),
  }));
  const height = (x: number, y: number) =>
    waves.reduce(
      (sum, w) =>
        sum +
        (Math.sin(((x * w.x + y * w.y) / size) * Math.PI * 2 + w.phase) *
          w.size) /
          (2 + Math.hypot(w.x, w.y)),
      0,
    );
  const canvas = drawing(size, (context) => {
    const image = context.createImageData(size, size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const here = height(x, y);
        image.data.set(
          [
            128 + (here - height(x + 1, y)) * 900,
            128 + (here - height(x, y + 1)) * 900,
            255,
            255,
          ],
          (y * size + x) * 4,
        );
      }
    context.putImageData(image, 0, 0);
  });
  const map = texture(canvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  return map;
}

/**
 * The board under the tiles. Red is metal, green a different value for each trace, and blue how far along it a
 * point lies, for the light that runs outwards.
 */
function board() {
  const size = 4096;
  const scale = size / (BOARD * 2);
  const lanes = 92;
  return texture(
    drawing(size, (context) => {
      context.fillStyle = "#000";
      context.fillRect(0, 0, size, size);
      context.lineJoin = "round";
      const next = random(11);
      for (let side = 0; side < 4; side++) {
        context.save();
        context.translate(size / 2, size / 2);
        context.rotate((side * Math.PI) / 2);
        for (let n = 0; n < lanes; n++) {
          const at = (n + 0.5) / lanes - 0.5;
          const from = at * HALF * 1.92;
          const to = at * BOARD * 1.86;
          const id = 40 + Math.floor(next() * 215);
          const start = HALF - 0.35;
          const bend = HALF + 0.55 + (1 - Math.abs(at) * 2) * 1.1;
          const end = BOARD - 0.62;
          const line = context.createLinearGradient(
            0,
            start * scale,
            0,
            end * scale,
          );
          line.addColorStop(0, `rgb(255 ${id} 0)`);
          line.addColorStop(1, `rgb(255 ${id} 255)`);
          context.strokeStyle = line;
          context.lineWidth = 0.055 * scale;
          context.beginPath();
          context.moveTo(from * scale, start * scale);
          context.lineTo(from * scale, bend * scale);
          context.lineTo(to * scale, (bend + Math.abs(to - from)) * scale);
          context.lineTo(to * scale, end * scale);
          context.stroke();
          context.fillStyle = "rgb(255 0 0)";
          context.fillRect(
            (to - 0.075) * scale,
            end * scale,
            0.15 * scale,
            0.42 * scale,
          );
          if (n % 3 === 1) {
            context.beginPath();
            context.arc(
              from * scale,
              bend * scale,
              0.085 * scale,
              0,
              Math.PI * 2,
            );
            context.fill();
          }
        }
        context.restore();
      }
    }),
  );
}

function tileMaterial(photos: THREE.DataArrayTexture) {
  const material = new THREE.MeshPhysicalMaterial({
    roughness: 0.26,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    envMapIntensity: 0.95,
  });
  const uniforms = { photos: { value: photos }, glaze: { value: glaze() } };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute vec4 faces;
        varying vec3 vTile;
        varying vec4 vFaces;
        varying float vUp;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vTile = position;
        vFaces = faces;
        vUp = normal.y;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform mediump sampler2DArray photos;
        uniform sampler2D glaze;
        varying vec3 vTile;
        varying vec4 vFaces;
        varying float vUp;
        float glazed;
        vec2 spot;`,
      )
      .replace(
        "#include <map_fragment>",
        `vec2 flat2 = vTile.xz + 0.5;
        if (vUp < 0.0) flat2.y = 1.0 - flat2.y;
        float turns = vUp < 0.0 ? 0.0 : vFaces.y;
        vec2 c = flat2 - 0.5;
        float s = turns < 0.5 ? 0.0 : turns < 1.5 ? 1.0 : turns < 2.5 ? 0.0 : -1.0;
        float k = turns < 0.5 ? 1.0 : turns < 1.5 ? 0.0 : turns < 2.5 ? -1.0 : 0.0;
        spot = vec2(k * c.x + s * c.y, -s * c.x + k * c.y) + 0.5;
        vec3 photo = texture(photos, vec3(clamp(spot, 0.004, 0.996), vUp < 0.0 ? vFaces.z : vFaces.x)).rgb;
        float edge = 0.5 - max(abs(c.x), abs(c.y));
        float wall = 1.0 - smoothstep(0.35, 0.8, abs(vUp));
        float drip = 0.5 + 0.5 * sin((vTile.x + vTile.z) * 21.0 + vFaces.w * 40.0);
        float bare = wall * smoothstep(0.012 + drip * 0.022, 0.0, abs(vTile.y));
        vec3 clay = mix(vec3(0.50, 0.25, 0.14), vec3(0.62, 0.36, 0.22), drip);
        photo *= mix(0.80, 1.0, smoothstep(0.0, 0.03, edge));
        diffuseColor.rgb = mix(photo * (0.94 + 0.12 * vFaces.w), vec3(0.80, 0.81, 0.77), wall * 0.85);
        diffuseColor.rgb = mix(diffuseColor.rgb, clay, bare);
        glazed = 1.0 - bare;`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `float roughnessFactor = mix(0.95, roughness, glazed);`,
      )
      .replace(
        "#include <clearcoat_normal_fragment_begin>",
        `#include <clearcoat_normal_fragment_begin>
        vec2 ripple = texture(glaze, vTile.xz * 0.55 + vFaces.w * 7.0).xy - 0.5;
        vec2 fine = texture(glaze, vTile.xz * 2.1 + vFaces.w * 3.0).xy - 0.5;
        vec3 across = normalize(dFdx(vViewPosition) + 1e-6);
        across = normalize(across - clearcoatNormal * dot(across, clearcoatNormal));
        clearcoatNormal = normalize(clearcoatNormal + (across * (ripple.x + fine.x * 0.35) + cross(clearcoatNormal, across) * (ripple.y + fine.y * 0.35)) * 0.16);`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
        material.clearcoat *= glazed;`,
      );
  };
  return material;
}

function boardMaterial(map: THREE.Texture, clock: { value: number }) {
  const material = new THREE.MeshPhysicalMaterial({
    color: "#0b2a86",
    roughness: 0.5,
    clearcoat: 0.3,
    clearcoatRoughness: 0.3,
    envMapIntensity: 0.6,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.traces = { value: map };
    shader.uniforms.clock = clock;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vPlace;\nvarying float vTop;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvPlace = position;\nvTop = normal.y;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform sampler2D traces;
        uniform float clock;
        varying vec3 vPlace;
        varying float vTop;
        vec3 trace;
        float metal;`,
      )
      .replace(
        "#include <map_fragment>",
        `trace = texture(traces, vPlace.xz / ${(BOARD * 2).toFixed(3)} + 0.5).rgb * step(0.5, vTop);
        float pad = step(trace.g, 0.02) * trace.r;
        metal = pad;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.70, 0.78, 0.92), trace.r * (1.0 - pad) * 0.62);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.72, 0.36), pad);`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        "float metalnessFactor = metal;",
      )
      .replace(
        "#include <emissivemap_fragment>",
        `float run = fract(trace.g * 7.3 + clock * (0.35 + trace.g * 0.4) - trace.b * 1.15);
        totalEmissiveRadiance += vec3(1.0, 0.70, 0.20) * smoothstep(0.86, 1.0, run) * trace.r * (1.0 - pad) * 1.7;`,
      );
  };
  return material;
}

const ease = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export interface TileOptions {
  /** 0 for the opening view, 1 for the close one. */
  progress(): number;
  /** Told whenever most tiles show the other picture. */
  onLoad(side: 0 | 1): void;
}

export async function tiles(
  { scene, camera, still }: Stage,
  { progress, onLoad }: TileOptions,
): Promise<Actor> {
  scene.environmentIntensity = 0.62;
  scene.environmentRotation.y = 2.2;
  scene.fog = new THREE.Fog("#cfd7d1", 36, 74);

  const sun = new THREE.DirectionalLight("#fff4e2", 2.5);
  sun.position.set(-13, 17, -7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 5;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  const reach = BOARD + 2;
  Object.assign(sun.shadow.camera, {
    left: -reach,
    right: reach,
    top: reach,
    bottom: -reach,
    far: 60,
  });
  scene.add(sun);

  const clock = { value: 0 };
  const photos = await photographs();
  const base = new THREE.Mesh(
    new RoundedBoxGeometry(BOARD * 2, 0.5, BOARD * 2, 4, 0.12),
    boardMaterial(board(), clock),
  );
  base.position.y = -0.36;
  base.receiveShadow = base.castShadow = true;
  const mortar = new THREE.Mesh(
    new THREE.BoxGeometry(HALF * 2 + 0.06, 0.1, HALF * 2 + 0.06),
    new THREE.MeshStandardMaterial({ color: "#b9b6aa", roughness: 1 }),
  );
  mortar.position.y = -0.075;
  mortar.receiveShadow = true;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(160, 160),
    new THREE.ShadowMaterial({ color: "#16233c", opacity: 0.3 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.62;
  ground.receiveShadow = true;
  scene.add(base, mortar, ground);

  const next = random(3);
  const geometry = new RoundedBoxGeometry(1, THICK, 1, 3, 0.022);
  const faces = new Float32Array(COUNT * 4);
  const quarter = [
    [3, 2],
    [0, 1],
  ];
  const slots = Array.from({ length: COUNT }, (_, n) => {
    const x = n % COLUMNS;
    const z = Math.floor(n / COLUMNS);
    faces.set(
      [
        Math.floor(next() * PATTERN),
        quarter[z % 2]?.[x % 2] ?? 0,
        PATTERN + ((n * 17 + z * 5) % FIGURES),
        next(),
      ],
      n * 4,
    );
    return {
      x: (x - (COLUMNS - 1) / 2) * PITCH,
      z: (z - (COLUMNS - 1) / 2) * PITCH,
      lift: next() * 0.022,
      tilt: [next() - 0.5, next() - 0.5, next() - 0.5] as const,
      delay:
        (Math.hypot(x - 1, z - COLUMNS + 2) / (COLUMNS * 1.35)) * SPREAD +
        next() * 0.22,
    };
  });
  geometry.setAttribute("faces", new THREE.InstancedBufferAttribute(faces, 4));
  const mesh = new THREE.InstancedMesh(geometry, tileMaterial(photos), COUNT);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  scene.add(mesh);

  const pose = new THREE.Object3D();
  const place = (side: number, elapsed: number) => {
    slots.forEach((slot, n) => {
      const t = clamp((elapsed - slot.delay) / TURN);
      const turned = ease(t);
      pose.position.set(
        slot.x,
        slot.lift + Math.sin(t * Math.PI) * 1.15,
        slot.z,
      );
      pose.rotation.set(
        (side + turned) * Math.PI + slot.tilt[0] * 0.012,
        slot.tilt[1] * 0.014,
        slot.tilt[2] * 0.012,
      );
      pose.updateMatrix();
      mesh.setMatrixAt(n, pose.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };

  const CYCLE = HOLD + SPREAD + TURN + 0.4;
  const views = [
    {
      from: new THREE.Vector3(-16.6, 18.2, 25.7),
      to: new THREE.Vector3(0, 0, 0.6),
    },
    {
      from: new THREE.Vector3(6.2, 3.4, 12.6),
      to: new THREE.Vector3(-1.6, 1.9, -1),
    },
  ] as const;
  const target = new THREE.Vector3();
  let shown = progress();
  let side: 0 | 1 = 0;
  let settled = -1;
  let narrow = false;
  let began: number | undefined;

  place(0, 0);
  return {
    resize(aspect) {
      narrow = aspect < 0.9;
      camera.fov = narrow ? 44 : 28;
    },
    update({ time, delta, pointer }) {
      began ??= time;
      clock.value = still ? 0.4 : time;
      const cycle = Math.floor((time - began) / CYCLE);
      const elapsed = still ? 0 : time - began - cycle * CYCLE - HOLD;
      if (elapsed > 0 || settled !== cycle) {
        place(cycle % 2, elapsed);
        if (elapsed <= 0) settled = cycle;
      }
      const now = ((cycle + (elapsed > SPREAD / 2 ? 1 : 0)) % 2) as 0 | 1;
      if (now !== side) {
        side = now;
        onLoad(side);
      }
      shown += (progress() - shown) * (still ? 1 : 1 - Math.exp(-delta * 5));
      const mix = ease(clamp(shown));
      camera.position.lerpVectors(views[0].from, views[1].from, mix);
      target.lerpVectors(views[0].to, views[1].to, mix);
      if (narrow) {
        shift(camera, 0.08 * (1 - mix), 0.2 * (1 - mix));
      }
      if (!narrow) shift(camera, 0.3 * (1 - mix), 0.03 * (1 - mix));
      camera.position.x += Math.sin(time * 0.16) * 0.7 + pointer.x * 0.7;
      camera.position.y +=
        Math.sin(time * 0.21) * 0.25 - pointer.y * 0.4 * (1 - mix * 0.6);
      camera.lookAt(target);
      return true;
    },
    dispose() {
      photos.dispose();
    },
  };
}
