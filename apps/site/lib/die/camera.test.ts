import { describe, expect, test } from "bun:test";
import {
  focalScale,
  isPortrait,
  mixPose,
  type Pose,
  pickDie,
  poseAlong,
  projectDie,
  type Viewport,
} from "./camera";
import {
  HOME_POSE,
  HOME_POSE_PORTRAIT,
  PLAN_POSE,
  PLAN_POSE_PORTRAIT,
} from "./stops";

const viewports: Viewport[] = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

const poses: [string, Pose][] = [
  ["home", HOME_POSE],
  ["home, portrait", HOME_POSE_PORTRAIT],
  ["plan", PLAN_POSE],
  ["plan, portrait", PLAN_POSE_PORTRAIT],
];

const views = poses.flatMap(([name, pose]) =>
  viewports.map((viewport): [string, Pose, Viewport] => [
    `${name} at ${viewport.width}x${viewport.height}`,
    pose,
    viewport,
  ]),
);

const steps = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
const insideSteps = [0.001, 0.1, 0.25, 0.5, 0.75, 0.9, 0.999];

function centred(camera: Pose["camera"], roll = 0): Pose {
  return { camera, target: [0, 0, 0], focal: 1.2, roll, shift: [0, 0] };
}

function project(pose: Pose, viewport: Viewport, u: number, v: number) {
  const pixel = projectDie(pose, viewport, u, v);
  if (!pixel) throw new Error(`${u}, ${v} is not in view`);
  return pixel;
}

function numbers({ camera, target, focal, roll, shift }: Pose) {
  return [...camera, ...target, focal, roll, ...shift];
}

function expectPose(actual: Pose, expected: Pose) {
  const wanted = numbers(expected);
  numbers(actual).forEach((value, i) => {
    expect(value).toBeCloseTo(wanted[i], 9);
  });
}

function average(a: Pose, b: Pose): Pose {
  const mean = (x: number, y: number) => (x + y) / 2;
  return {
    camera: [
      mean(a.camera[0], b.camera[0]),
      mean(a.camera[1], b.camera[1]),
      mean(a.camera[2], b.camera[2]),
    ],
    target: [
      mean(a.target[0], b.target[0]),
      mean(a.target[1], b.target[1]),
      mean(a.target[2], b.target[2]),
    ],
    focal: mean(a.focal, b.focal),
    roll: mean(a.roll, b.roll),
    shift: [mean(a.shift[0], b.shift[0]), mean(a.shift[1], b.shift[1])],
  };
}

const first: Pose = {
  camera: [0, -1, 2],
  target: [0, 0, 0],
  focal: 1,
  roll: 0,
  shift: [0, 0.1],
};
const second: Pose = {
  camera: [1, -2, 4],
  target: [0.2, -0.4, 0],
  focal: 2,
  roll: 0.5,
  shift: [0.2, -0.3],
};
const third: Pose = {
  camera: [-3, -0.5, 1],
  target: [-0.2, 0.2, 0.1],
  focal: 0.5,
  roll: -0.7,
  shift: [-0.1, 0],
};
const stops = [first, second, third];

describe("projectDie and pickDie", () => {
  test.each(views)("picking undoes projecting: %s", (_, pose, viewport) => {
    for (const u of insideSteps) {
      for (const v of insideSteps) {
        const pixel = project(pose, viewport, u, v);
        const picked = pickDie(pose, viewport, pixel.x, pixel.y);
        expect(picked).not.toBeNull();
        expect(picked?.u).toBeCloseTo(u, 6);
        expect(picked?.v).toBeCloseTo(v, 6);
      }
    }
  });

  test.each(views)("projecting undoes picking: %s", (_, pose, viewport) => {
    let hits = 0;
    for (const across of steps) {
      for (const down of steps) {
        const x = across * viewport.width;
        const y = down * viewport.height;
        const picked = pickDie(pose, viewport, x, y);
        if (!picked) continue;
        hits++;
        const pixel = project(pose, viewport, picked.u, picked.v);
        expect(pixel.x).toBeCloseTo(x, 4);
        expect(pixel.y).toBeCloseTo(y, 4);
      }
    }
    expect(hits).toBeGreaterThan(0);
  });

  test.each(views)("picks nothing beside the die: %s", (_, pose, viewport) => {
    const outside: [number, number][] = [
      [-0.05, 0.5],
      [1.05, 0.5],
      [0.5, -0.05],
      [0.5, 1.05],
      [-0.2, -0.2],
      [1.2, 1.2],
    ];
    for (const [u, v] of outside) {
      const { x, y } = project(pose, viewport, u, v);
      expect(pickDie(pose, viewport, x, y)).toBeNull();
    }
  });

  test("puts u to the right and v downwards", () => {
    const pose = centred([0, -0.4, 2]);
    for (const viewport of viewports) {
      const topLeft = project(pose, viewport, 0, 0);
      const topRight = project(pose, viewport, 1, 0);
      const bottomLeft = project(pose, viewport, 0, 1);

      expect(topRight.x).toBeGreaterThan(topLeft.x);
      expect(bottomLeft.y).toBeGreaterThan(topLeft.y);
    }
  });

  test.each<[string, Pose]>([
    ["from the front", centred([0, -1, 1.2])],
    ["from the side", centred([0.8, -0.6, 1.5])],
    ["rolled", centred([0.1, -0.8, 1.6], 0.6)],
    ["from straight above", centred([0, 0, 2])],
  ])("centres a die looked at straight: %s", (_, pose) => {
    for (const viewport of viewports) {
      const { x, y } = project(pose, viewport, 0.5, 0.5);
      const away = Math.hypot(x - viewport.width / 2, y - viewport.height / 2);
      expect(away).toBeLessThan(0.03 * viewport.height);
    }
  });

  test("a shift moves every point by that share of the viewport", () => {
    const pose = centred([0.3, -0.8, 1.6], 0.4);
    const shifted: Pose = { ...pose, shift: [0.2, 0.1] };
    for (const viewport of viewports) {
      for (const u of steps) {
        for (const v of steps) {
          const before = project(pose, viewport, u, v);
          const after = project(shifted, viewport, u, v);
          expect(after.x - before.x).toBeCloseTo(0.2 * viewport.width, 6);
          expect(after.y - before.y).toBeCloseTo(-0.1 * viewport.height, 6);
        }
      }
    }
  });
});

describe("isPortrait", () => {
  test.each([
    [390, 844, true],
    [800, 1000, true],
    [801, 1000, false],
    [768, 768, false],
    [1440, 900, false],
  ])("%p x %p is %p", (width, height, expected) => {
    expect(isPortrait({ width, height })).toBe(expected);
  });
});

describe("focalScale", () => {
  test.each([
    ["portrait", 390, 844, 1],
    ["the portrait limit", 800, 1000, 1],
    ["just wider than portrait", 810, 1000, 0.81 / 1.45],
    ["a square", 1000, 1000, 1 / 1.45],
    ["a tablet", 1024, 768, 1024 / 768 / 1.45],
    ["the full-scale limit", 1450, 1000, 1],
    ["a laptop", 1440, 900, 1],
    ["an ultrawide", 3440, 1440, 1],
  ])("for %s", (_, width, height, expected) => {
    expect(focalScale({ width, height })).toBeCloseTo(expected, 9);
  });
});

describe("mixPose", () => {
  test("starts at the first pose and ends at the second", () => {
    expectPose(mixPose(first, second, 0), first);
    expectPose(mixPose(first, second, 1), second);
  });

  test("averages halfway", () => {
    expectPose(mixPose(first, second, 0.5), {
      camera: [0.5, -1.5, 3],
      target: [0.1, -0.2, 0],
      focal: 1.5,
      roll: 0.25,
      shift: [0.1, -0.1],
    });
  });
});

describe("poseAlong", () => {
  test("is at a stop on each whole position", () => {
    stops.forEach((pose, position) => {
      expect(poseAlong(stops, position)).toEqual(pose);
    });
  });

  test.each([-0.1, -0.09, -0.05, 0.05, 0.09, 0.1])(
    "rests at a stop %p away from it",
    (offset) => {
      stops.forEach((pose, position) => {
        expectPose(poseAlong(stops, position + offset), pose);
      });
    },
  );

  test("is the average halfway between stops", () => {
    expectPose(poseAlong(stops, 0.5), average(first, second));
    expectPose(poseAlong(stops, 1.5), average(second, third));
  });

  test("stays at the ends outside the range", () => {
    for (const position of [-0.5, -1, -100])
      expectPose(poseAlong(stops, position), first);
    for (const position of [2.5, 3, 100])
      expectPose(poseAlong(stops, position), third);
  });

  test.each([-3, 0, 0.5, 1, 7.25])("holds a lone pose at %p", (position) => {
    expectPose(poseAlong([second], position), second);
  });

  test("refuses an empty list", () => {
    expect(() => poseAlong([], 0)).toThrow();
  });
});
