import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  type Actor,
  drawing,
  random,
  type Stage,
  shift,
  texture,
} from "./stage";

export type Chip = "rw0" | "rw1";

type Draw = CanvasRenderingContext2D;

const GOLD = new THREE.MeshStandardMaterial({
  color: "#e2b368",
  metalness: 1,
  roughness: 0.28,
});
const TIN = new THREE.MeshStandardMaterial({
  color: "#d9dbdc",
  metalness: 1,
  roughness: 0.34,
});
const CERAMIC = new THREE.MeshStandardMaterial({
  color: "#a58a6c",
  roughness: 0.55,
});
const EPOXY = new THREE.MeshStandardMaterial({
  color: "#17181a",
  roughness: 0.62,
});
const FERRITE = new THREE.MeshStandardMaterial({
  color: "#4a4d50",
  roughness: 0.75,
  metalness: 0.2,
});

function mesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
  x = 0,
  y = 0,
  z = 0,
) {
  const object = new THREE.Mesh(geometry, material);
  object.position.set(x, y, z);
  object.castShadow = object.receiveShadow = true;
  return object;
}

function plate(width: number, depth: number, radius: number) {
  const shape = new THREE.Shape();
  const [x, y] = [width / 2, depth / 2];
  shape.moveTo(-x + radius, -y);
  shape.lineTo(x - radius, -y);
  shape.absarc(x - radius, -y + radius, radius, -Math.PI / 2, 0);
  shape.lineTo(x, y - radius);
  shape.absarc(x - radius, y - radius, radius, 0, Math.PI / 2);
  shape.lineTo(-x + radius, y);
  shape.absarc(-x + radius, y - radius, radius, Math.PI / 2, Math.PI);
  shape.lineTo(-x, -y + radius);
  shape.absarc(-x + radius, -y + radius, radius, Math.PI, Math.PI * 1.5);
  return shape;
}

/** A plate lying flat with its underside at 0, and texture coordinates from 0 to 1 over its top. */
function slab(
  width: number,
  depth: number,
  height: number,
  radius: number,
  bevel: number,
  holes: THREE.Path[] = [],
) {
  const shape = plate(width - bevel * 2, depth - bevel * 2, radius);
  shape.holes.push(...holes);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height - bevel * 2,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 5,
    curveSegments: 14,
  });
  geometry.translate(0, 0, bevel);
  geometry.rotateX(-Math.PI / 2);
  const place = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let n = 0; n < place.count; n++)
    uv.setXY(n, place.getX(n) / width + 0.5, 0.5 - place.getZ(n) / depth);
  return geometry;
}

/** Solder-tipped ceramic parts. `spots` are x, z and quarter turns. */
function passives(
  spots: readonly (readonly [number, number, number])[],
  length: number,
  width: number,
  height: number,
  y: number,
) {
  const group = new THREE.Group();
  const tip = length * 0.24;
  const body = new RoundedBoxGeometry(
    length - tip,
    height * 0.96,
    width * 0.96,
    2,
    height * 0.08,
  );
  const ends = [-1, 1].map((side) =>
    new RoundedBoxGeometry(tip, height, width, 2, height * 0.14).translate(
      (side * (length - tip)) / 2,
      0,
      0,
    ),
  );
  const parts = [
    [body, CERAMIC],
    [mergeGeometries(ends), TIN],
  ] as const;
  const pose = new THREE.Object3D();
  for (const [geometry, material] of parts) {
    const all = new THREE.InstancedMesh(geometry, material, spots.length);
    spots.forEach(([x, z, turns], n) => {
      pose.position.set(x, y + height / 2, z);
      pose.rotation.y = (turns * Math.PI) / 2;
      pose.updateMatrix();
      all.setMatrixAt(n, pose.matrix);
    });
    all.castShadow = all.receiveShadow = true;
    group.add(all);
  }
  return group;
}

function speckle(size: number, low: number, high: number, seed: number) {
  const next = random(seed);
  return (context: Draw) => {
    const image = context.createImageData(size, size);
    for (let n = 0; n < image.data.length; n += 4) {
      const value = low + next() * (high - low);
      image.data.set([value, value, value, 255], n);
    }
    context.putImageData(image, 0, 0);
  };
}

/** A square code as laser markers leave it. Decorative: it holds no data. */
function code(context: Draw, x: number, y: number, size: number, seed: number) {
  const cells = 16;
  const cell = size / cells;
  const next = random(seed);
  for (let row = 0; row < cells; row++)
    for (let column = 0; column < cells; column++) {
      const solid = column === 0 || row === cells - 1;
      const dashed =
        (row === 0 && column % 2 === 0) ||
        (column === cells - 1 && row % 2 === 1);
      const inside = row > 0 && column < cells - 1 && next() > 0.5;
      if (solid || dashed || inside)
        context.fillRect(
          x + column * cell,
          y + row * cell,
          cell * 0.96,
          cell * 0.96,
        );
    }
}

/** The eight-pointed star of the tiles, as an outline. */
function star(context: Draw, x: number, y: number, radius: number) {
  context.beginPath();
  for (let n = 0; n < 16; n++) {
    const reach = n % 2 ? radius * 0.765 : radius;
    const angle = (n * Math.PI) / 8;
    context.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
  }
  context.closePath();
}

/** Nickel-plated copper with laser marks. */
function lidMaterial(name: string, font: string, seed: number) {
  const size = 2048;
  const marks = (ink: string, ground: (context: Draw) => void) =>
    drawing(size, (context) => {
      ground(context);
      context.fillStyle = context.strokeStyle = ink;
      context.lineWidth = 7;
      context.textBaseline = "alphabetic";
      star(context, 356, 372, 118);
      context.stroke();
      star(context, 356, 372, 62);
      context.fill();
      context.font = `500 236px ${font}`;
      context.letterSpacing = "-8px";
      context.fillText("aznik", 236, 1150);
      context.font = `400 118px ${font}`;
      context.letterSpacing = "2px";
      context.fillText(name, 246, 1322);
      code(context, 1540, 1540, 260, seed);
      context.beginPath();
      context.moveTo(130, size - 130);
      context.lineTo(130, size - 226);
      context.lineTo(226, size - 130);
      context.fill();
    });
  const next = random(seed);
  const brushed = (low: number, high: number) => (context: Draw) => {
    context.fillStyle = `rgb(${low} ${low} ${low})`;
    context.fillRect(0, 0, size, size);
    for (let n = 0; n < 5200; n++) {
      const value = low + next() * (high - low);
      context.fillStyle = `rgb(${value} ${value} ${value} / 0.35)`;
      context.fillRect(
        next() * size - 300,
        next() * size,
        300 + next() * 900,
        1 + next() * 1.6,
      );
    }
  };
  return new THREE.MeshPhysicalMaterial({
    color: "#cfd0cd",
    metalness: 1,
    roughness: 1,
    map: texture(marks("#55585b", brushed(236, 255)), true),
    roughnessMap: texture(marks("rgb(200 200 200)", brushed(48, 82))),
    bumpMap: texture(marks("#000", brushed(150, 190))),
    bumpScale: 0.35,
  });
}

function substrateMaterial(tone: string, line: string) {
  const size = 2048;
  const map = drawing(size, (context) => {
    context.fillStyle = tone;
    context.fillRect(0, 0, size, size);
    context.strokeStyle = line;
    context.lineWidth = 2.4;
    for (let side = 0; side < 4; side++) {
      context.save();
      context.translate(size / 2, size / 2);
      context.rotate((side * Math.PI) / 2);
      for (let n = -82; n <= 82; n++) {
        const near = n * 10.2;
        const far = n * 12;
        context.beginPath();
        context.moveTo(near, 640);
        context.lineTo(near, 800);
        context.lineTo(far, 800 + Math.abs(far - near));
        context.lineTo(far, 985);
        context.stroke();
      }
      context.restore();
    }
  });
  return new THREE.MeshPhysicalMaterial({
    map: texture(map, true),
    bumpMap: texture(map),
    bumpScale: 0.6,
    roughness: 0.42,
    clearcoat: 0.35,
    clearcoatRoughness: 0.3,
  });
}

function rw1(font: string) {
  const chip = new THREE.Group();
  const base = mesh(
    slab(7, 7, 0.17, 0.08, 0.012),
    substrateMaterial("#12281f", "#1d3a2e"),
  );
  const skirt = mesh(slab(5.7, 5.7, 0.12, 0.3, 0.025), TIN, 0, 0.17, 0);
  skirt.material = new THREE.MeshStandardMaterial({
    color: "#c6c7c4",
    metalness: 1,
    roughness: 0.36,
  });
  const lid = mesh(
    slab(5.02, 5.02, 0.2, 0.34, 0.045),
    lidMaterial("RW1", font, 7),
    0,
    0.27,
    0,
  );
  chip.add(base, skirt, lid);

  const spots: [number, number, number][] = [];
  for (let n = -10; n <= 10; n++) {
    if (Math.abs(n) === 5) continue;
    for (const side of [-1, 1]) {
      spots.push([n * 0.245, side * 3.12, 1], [side * 3.12, n * 0.245, 0]);
    }
  }
  chip.add(passives(spots, 0.2, 0.11, 0.1, 0.17));

  const marks: THREE.BufferGeometry[] = [];
  for (const [x, z] of [
    [3.27, 3.27],
    [3.27, -3.27],
    [-3.27, -3.27],
  ] as const)
    marks.push(
      new THREE.CylinderGeometry(0.075, 0.075, 0.006, 28).translate(
        x,
        0.173,
        z,
      ),
    );
  const corner = new THREE.CylinderGeometry(0.17, 0.17, 0.006, 3);
  corner.rotateY(Math.PI / 12).translate(-3.22, 0.173, 3.22);
  marks.push(corner);
  chip.add(mesh(mergeGeometries(marks.map((m) => m.toNonIndexed())), GOLD));

  const balls = 44;
  const grid = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.052, 12, 8),
    TIN,
    balls * balls,
  );
  const pose = new THREE.Object3D();
  for (let n = 0; n < balls * balls; n++) {
    pose.position.set(
      ((n % balls) - (balls - 1) / 2) * 0.152,
      -0.026,
      (Math.floor(n / balls) - (balls - 1) / 2) * 0.152,
    );
    pose.updateMatrix();
    grid.setMatrixAt(n, pose.matrix);
  }
  grid.castShadow = true;
  chip.add(grid);
  return chip;
}

const BOARD = { width: 10.4, depth: 7.2 };

/** Copper, holes and print of the prototype's board, as height, colour and metal. */
function boardMaterial(font: string) {
  const size = 3072;
  const scale = size / BOARD.width;
  const height = Math.round(BOARD.depth * scale);
  type Layer = "colour" | "metal" | "relief";
  const layer = (kind: Layer) =>
    drawing(
      size,
      (context) => {
        const tone = {
          colour: { mask: "#0d1013", copper: "#1a2026", bare: "#e4b56b" },
          metal: {
            mask: "rgb(0 120 0)",
            copper: "rgb(0 110 0)",
            bare: "rgb(0 80 255)",
          },
          relief: { mask: "#606060", copper: "#8a8a8a", bare: "#a0a0a0" },
        }[kind];
        const print = {
          colour: "#d9dcd8",
          metal: "rgb(0 200 0)",
          relief: "#999",
        }[kind];
        const next = random(21);
        context.fillStyle = tone.mask;
        context.fillRect(0, 0, size, height);
        context.translate(size / 2, height / 2);
        context.scale(scale, scale);
        context.lineJoin = context.lineCap = "round";
        context.strokeStyle = tone.copper;
        context.lineWidth = 0.022;
        for (let side = 0; side < 4; side++) {
          context.save();
          context.rotate((side * Math.PI) / 2);
          const length = side % 2 ? 4.9 : 3.3;
          for (let n = -26; n <= 26; n++) {
            const near = n * 0.052;
            const far = n * (side % 2 ? 0.1 : 0.115);
            const bend = 1.72 + (27 - Math.abs(n)) * 0.012;
            const stop = length - next() * 0.9;
            context.beginPath();
            context.moveTo(near, 1.3);
            context.lineTo(near, bend);
            context.lineTo(far, bend + Math.abs(far - near));
            context.lineTo(far, stop);
            context.stroke();
          }
          context.restore();
        }
        const via = (x: number, y: number, r: number) => {
          context.fillStyle = tone.bare;
          context.beginPath();
          context.arc(x, y, r, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = kind === "metal" ? "rgb(0 200 0)" : "#050607";
          context.beginPath();
          context.arc(x, y, r * 0.5, 0, Math.PI * 2);
          context.fill();
        };
        for (let n = 0; n < 420; n++) {
          const x = (next() - 0.5) * 9.8;
          const y = (next() - 0.5) * 6.7;
          if (Math.abs(x) < 1.7 && Math.abs(y) < 1.7) continue;
          via(x, y, 0.026);
        }
        for (const x of [-4.78, 4.78])
          for (const y of [-3.18, 3.18]) {
            context.strokeStyle = tone.bare;
            context.lineWidth = 0.13;
            context.beginPath();
            context.arc(x, y, 0.235, 0, Math.PI * 2);
            context.stroke();
          }
        context.strokeStyle = context.fillStyle = print;
        context.lineWidth = 0.02;
        context.strokeRect(-1.62, -1.62, 3.24, 3.24);
        for (const [x, y, w, h, name] of PARTS) {
          context.strokeRect(
            x - w / 2 - 0.05,
            y - h / 2 - 0.05,
            w + 0.1,
            h + 0.1,
          );
          context.font = `500 0.13px ${font}`;
          context.fillText(name, x - w / 2 - 0.05, y - h / 2 - 0.1);
        }
        context.font = `500 0.42px ${font}`;
        context.fillText("aznik", -4.3, 3.18);
        context.font = `400 0.19px ${font}`;
        context.fillText("RW0 prototype", -3.08, 3.18);
      },
      height,
    );
  return new THREE.MeshPhysicalMaterial({
    map: texture(layer("colour"), true),
    roughnessMap: texture(layer("metal")),
    metalnessMap: texture(layer("metal")),
    bumpMap: texture(layer("relief")),
    bumpScale: 0.9,
    metalness: 1,
    roughness: 1,
    clearcoat: 0.25,
    clearcoatRoughness: 0.35,
  });
}

/** Parts on the prototype's board: x, z, width, depth, printed name and height. */
const PARTS: readonly (readonly [
  number,
  number,
  number,
  number,
  string,
  number,
  "coil" | "chip" | "can",
])[] = [
  [-3.55, -1.9, 0.72, 0.72, "L1", 0.36, "coil"],
  [-3.55, -0.95, 0.72, 0.72, "L2", 0.36, "coil"],
  [-3.55, 0, 0.72, 0.72, "L3", 0.36, "coil"],
  [-2.65, -1.9, 0.5, 0.5, "U4", 0.1, "chip"],
  [-2.65, -0.95, 0.5, 0.5, "U5", 0.1, "chip"],
  [-2.65, 0, 0.5, 0.5, "U6", 0.1, "chip"],
  [2.75, -1.75, 0.8, 0.6, "U2", 0.16, "chip"],
  [2.8, 0.9, 0.62, 0.62, "U3", 0.1, "chip"],
  [2.75, -0.55, 0.36, 0.3, "Y1", 0.1, "can"],
  [-2.7, 1.35, 0.5, 0.5, "C1", 0.55, "can"],
  [-3.4, 1.35, 0.5, 0.5, "C2", 0.55, "can"],
  [-4.1, 1.35, 0.5, 0.5, "C3", 0.55, "can"],
];

function rw0(font: string) {
  const board = new THREE.Group();
  const holes = [-4.78, 4.78].flatMap((x) =>
    [-3.18, 3.18].map((y) =>
      new THREE.Path().absarc(x, y, 0.17, 0, Math.PI * 2, true),
    ),
  );
  board.add(
    mesh(
      slab(BOARD.width, BOARD.depth, 0.16, 0.22, 0.008, holes),
      boardMaterial(font),
    ),
  );
  const top = 0.16;
  const legs: THREE.BufferGeometry[] = [];
  for (const [x, z, width, depth, name, height, kind] of PARTS) {
    if (kind === "can" && height > 0.3) {
      board.add(
        mesh(
          new RoundedBoxGeometry(width, 0.07, depth, 2, 0.02),
          EPOXY,
          x,
          top + 0.035,
          z,
        ),
        mesh(
          new THREE.CylinderGeometry(width * 0.44, width * 0.44, height, 40),
          TIN,
          x,
          top + 0.07 + height / 2,
          z,
        ),
      );
      continue;
    }
    board.add(
      mesh(
        new RoundedBoxGeometry(
          width,
          height,
          depth,
          3,
          kind === "coil" ? 0.06 : 0.018,
        ),
        kind === "coil" ? FERRITE : kind === "can" ? TIN : EPOXY,
        x,
        top + height / 2 + 0.015,
        z,
      ),
    );
    if (name === "U2")
      for (let n = 0; n < 4; n++)
        for (const side of [-1, 1])
          legs.push(
            new THREE.BoxGeometry(0.06, 0.03, 0.16).translate(
              x + (n - 1.5) * 0.19,
              top + 0.02,
              z + side * (depth / 2 + 0.06),
            ),
          );
  }
  board.add(mesh(mergeGeometries(legs), TIN));

  const substrate = mesh(
    slab(3.1, 3.1, 0.11, 0.05, 0.01),
    substrateMaterial("#14251d", "#1f382c"),
    0,
    top + 0.05,
    0,
  );
  const skirt = mesh(
    slab(2.62, 2.62, 0.09, 0.14, 0.02),
    new THREE.MeshStandardMaterial({
      color: "#c6c7c4",
      metalness: 1,
      roughness: 0.38,
    }),
    0,
    top + 0.16,
    0,
  );
  const lid = mesh(
    slab(2.3, 2.3, 0.13, 0.16, 0.03),
    lidMaterial("RW0", font, 4),
    0,
    top + 0.23,
    0,
  );
  board.add(substrate, skirt, lid);

  const small: [number, number, number][] = [];
  for (let n = -7; n <= 7; n++)
    for (const side of [-1, 1])
      small.push([n * 0.2, side * 1.86, 1], [side * 1.86, n * 0.2, 0]);
  for (let n = 0; n < 9; n++)
    small.push(
      [2.2 + (n % 3) * 0.32, 1.75 + Math.floor(n / 3) * 0.24, 0],
      [-4.25 + n * 0.21, -2.65, 1],
      [2.1 + n * 0.17, -2.45, 1],
    );
  board.add(passives(small, 0.16, 0.09, 0.08, top));

  const shell = new THREE.MeshStandardMaterial({
    color: "#c9cccd",
    metalness: 1,
    roughness: 0.3,
  });
  const jack = mesh(
    new RoundedBoxGeometry(1.75, 1.15, 1.45, 2, 0.05),
    shell,
    4.4,
    top + 0.57,
    -1.65,
  );
  const mouth = mesh(
    new THREE.BoxGeometry(0.02, 0.74, 1.06),
    new THREE.MeshStandardMaterial({ color: "#060708", roughness: 0.9 }),
    5.27,
    top + 0.55,
    -1.65,
  );
  const outline = plate(0.9, 0.34, 0.16);
  outline.holes.push(plate(0.8, 0.25, 0.12));
  const port = mesh(
    new THREE.ExtrudeGeometry(outline, { depth: 0.75, bevelEnabled: false }),
    shell,
    4.55,
    top + 0.19,
    0.25,
  );
  port.rotation.y = Math.PI / 2;
  const tongue = mesh(
    new THREE.BoxGeometry(0.6, 0.06, 0.62),
    EPOXY,
    4.86,
    top + 0.19,
    0.25,
  );
  board.add(jack, mouth, port, tongue);

  const pins: THREE.BufferGeometry[] = [];
  for (let n = 0; n < 20; n++)
    for (const row of [0, 1])
      pins.push(
        new THREE.BoxGeometry(0.062, 0.86, 0.062).translate(
          -0.2 + n * 0.2,
          top + 0.5,
          2.72 + row * 0.2,
        ),
      );
  board.add(
    mesh(mergeGeometries(pins), GOLD),
    mesh(
      new THREE.BoxGeometry(4.02, 0.25, 0.42),
      EPOXY,
      1.7,
      top + 0.125,
      2.82,
    ),
  );
  return board;
}

export async function chip(
  { scene, camera, still }: Stage,
  name: Chip,
  font: string,
): Promise<Actor> {
  scene.environmentIntensity = 0.95;
  scene.environmentRotation.set(0, 0.6, 0);
  const key = new THREE.DirectionalLight("#fff6ea", 2.2);
  key.position.set(-6, 11, -4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 7;
  key.shadow.bias = -0.0003;
  key.shadow.normalBias = 0.012;
  Object.assign(key.shadow.camera, {
    left: -8,
    right: 8,
    top: 8,
    bottom: -8,
    far: 30,
  });
  const rim = new THREE.DirectionalLight("#cfe0ff", 0.9);
  rim.position.set(7, 4, 6);
  scene.add(key, rim);

  const model = name === "rw1" ? rw1(font) : rw0(font);
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.ShadowMaterial({ color: "#101a2c", opacity: 0.34 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = name === "rw1" ? -0.08 : -0.02;
  ground.receiveShadow = true;
  scene.add(model, ground);

  const reach = name === "rw1" ? 19 : 23;
  const facing = name === "rw1" ? -0.52 : 0.5;
  let distance = reach;
  return {
    resize(aspect) {
      camera.fov = 27;
      distance = reach * Math.max(1, 1.42 / aspect);
      shift(camera, aspect > 1.2 ? 0.13 : 0, 0.02);
    },
    update({ time, pointer }) {
      const turn = still ? facing : facing + Math.sin(time * 0.22) * 0.34;
      const angle = turn + pointer.x * 0.35;
      const rise = 0.66 + pointer.y * 0.12 + Math.sin(time * 0.17) * 0.04;
      camera.position.set(
        Math.sin(angle) * Math.cos(rise) * distance,
        Math.sin(rise) * distance,
        Math.cos(angle) * Math.cos(rise) * distance,
      );
      camera.lookAt(0, 0.1, 0);
      return true;
    },
  };
}
