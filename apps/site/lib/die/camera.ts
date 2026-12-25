/**
 * The die is a unit square on z = 0 (a slab `HALF_DEPTH` thick) seen by a pinhole
 * camera. The shader traces the same rays, so picking and labels line up.
 */
export const HALF_DEPTH = 0.016;

type Vec3 = readonly [number, number, number];
type Vec2 = readonly [number, number];

export interface Pose {
  camera: Vec3;
  target: Vec3;
  /** Focal length, in viewport heights. */
  focal: number;
  /** Rotation about the view axis, in radians. */
  roll: number;
  /** Where the target lands: fractions of the width and height from the centre, up positive. */
  shift: Vec2;
}

export interface Viewport {
  width: number;
  height: number;
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [
  a[0] + b[0] * k,
  a[1] + b[1] * k,
  a[2] + b[2] * k,
];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};
const lerp = (a: number, b: number, t: number) =>
  t === 1 ? b : a + (b - a) * t;

/** Below this aspect ratio the die shrinks with the width instead of the height. */
export const FULL_SCALE_ASPECT = 1.45;
/** Matches the `max-aspect-ratio` breakpoint in the stylesheet. */
export const PORTRAIT_ASPECT = 0.8;

export function isPortrait({ width, height }: Viewport): boolean {
  return width / height <= PORTRAIT_ASPECT;
}

export function focalScale(viewport: Viewport): number {
  if (isPortrait(viewport)) return 1;
  return Math.min(1, viewport.width / viewport.height / FULL_SCALE_ASPECT);
}

function basis(pose: Pose) {
  const forward = unit(add(pose.target, pose.camera, -1));
  const right = unit(
    cross(forward, [Math.sin(pose.roll), Math.cos(pose.roll), 0]),
  );
  return { forward, right, up: cross(right, forward) };
}

/** The point of the die's face under a viewport pixel, or null beside the die. */
export function pickDie(
  pose: Pose,
  viewport: Viewport,
  x: number,
  y: number,
): { u: number; v: number } | null {
  const { width, height } = viewport;
  const { forward, right, up } = basis(pose);
  const qx = (x - width / 2 - pose.shift[0] * width) / height;
  const qy = (height / 2 - y - pose.shift[1] * height) / height;
  const ray = add(
    add(
      [
        forward[0] * pose.focal * focalScale(viewport),
        forward[1] * pose.focal * focalScale(viewport),
        forward[2] * pose.focal * focalScale(viewport),
      ],
      right,
      qx,
    ),
    up,
    qy,
  );
  if (ray[2] >= 0) return null;
  const hit = add(pose.camera, ray, (HALF_DEPTH - pose.camera[2]) / ray[2]);
  const u = hit[0] + 0.5;
  const v = 0.5 - hit[1];
  return u < 0 || u > 1 || v < 0 || v > 1 ? null : { u, v };
}

/** Where a point of the die's face lands in the viewport, in pixels. */
export function projectDie(
  pose: Pose,
  viewport: Viewport,
  u: number,
  v: number,
): { x: number; y: number } | null {
  const { width, height } = viewport;
  const { forward, right, up } = basis(pose);
  const ray = add([u - 0.5, 0.5 - v, HALF_DEPTH], pose.camera, -1);
  const depth = dot(ray, forward);
  if (depth <= 0) return null;
  const scale = (pose.focal * focalScale(viewport)) / depth;
  return {
    x: width / 2 + pose.shift[0] * width + dot(ray, right) * scale * height,
    y: height / 2 - pose.shift[1] * height - dot(ray, up) * scale * height,
  };
}

const smooth = (t: number) => t * t * (3 - 2 * t);

export function mixPose(a: Pose, b: Pose, t: number): Pose {
  const mix3 = (p: Vec3, q: Vec3): Vec3 => [
    lerp(p[0], q[0], t),
    lerp(p[1], q[1], t),
    lerp(p[2], q[2], t),
  ];
  return {
    camera: mix3(a.camera, b.camera),
    target: mix3(a.target, b.target),
    focal: lerp(a.focal, b.focal, t),
    roll: lerp(a.roll, b.roll, t),
    shift: [lerp(a.shift[0], b.shift[0], t), lerp(a.shift[1], b.shift[1], t)],
  };
}

/** The camera rests at each stop for this share of the way to the next one. */
const REST = 0.18;

/** `position` counts stops: 1.5 is halfway between the second and the third. */
export function poseAlong(poses: readonly Pose[], position: number): Pose {
  const last = poses.length - 1;
  const clamped = Math.min(last, Math.max(0, position));
  const index = Math.min(Math.floor(clamped), Math.max(0, last - 1));
  const from = poses[index];
  const to = poses[index + 1] ?? from;
  if (!from || !to) throw new Error("poseAlong needs at least one pose");
  const t = (clamped - index - REST) / (1 - 2 * REST);
  return mixPose(from, to, smooth(Math.min(1, Math.max(0, t))));
}
