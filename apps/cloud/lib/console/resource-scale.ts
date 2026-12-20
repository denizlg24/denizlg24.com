import {
  DEFAULT_CPU_LIMIT,
  type DeployCapacity,
  deriveMemoryCeilingMb,
  MAX_MEMORY_MB,
  MIN_MEMORY_MB,
} from "@repo/schemas/cloud";

export const RESOURCE_KEYS = [
  "memoryReservationMb",
  "memoryLimitMb",
  "cpuLimit",
] as const;
export type ResourceKey = (typeof RESOURCE_KEYS)[number];

export interface ResourceValues {
  memoryReservationMb: number;
  /** Null is automatic: `deriveMemoryCeilingMb(memoryReservationMb)`. */
  memoryLimitMb: number | null;
  cpuLimit: number;
}

export const MEMORY_STEPS_MB: readonly number[] = [
  64, 128, 192, 256, 384, 512, 768, 1_024, 1_536, 2_048, 3_072, 4_096, 6_144,
  8_192, 12_288, 16_384, 24_576, 32_768,
];

export const CPU_STEP = 0.25;

/**
 * `base` within `[min, max]`, plus every finite `include` value whatever its
 * range, sorted and deduplicated. Never empty: with nothing in range and
 * nothing to include it is `[min]`.
 */
export function stepsWith(
  base: readonly number[],
  {
    min,
    max,
    include = [],
  }: { min: number; max: number; include?: readonly number[] },
): number[] {
  const values = new Set(base.filter((step) => step >= min && step <= max));
  for (const value of include) {
    if (Number.isFinite(value)) values.add(value);
  }
  if (values.size === 0) values.add(min);
  return [...values].sort((a, b) => a - b);
}

/**
 * The index of `value` in `steps`, or of the nearest step when it is not on
 * one (a tie goes to the lower step). Out-of-range values land on the ends.
 */
export function stepIndex(steps: readonly number[], value: number): number {
  let best = 0;
  let distance = Number.POSITIVE_INFINITY;
  steps.forEach((step, index) => {
    const next = Math.abs(step - value);
    if (next < distance) {
      best = index;
      distance = next;
    }
  });
  return best;
}

/** The step at `index`, clamped to the ends. */
export function stepAt(steps: readonly number[], index: number): number {
  const clamped = Math.max(0, Math.min(steps.length - 1, Math.round(index)));
  return steps[clamped] ?? MIN_MEMORY_MB;
}

/**
 * Reservation steps: up to what is still allocatable once the other sites'
 * commitments are taken out (every step when that is unknown), always with
 * `current` on the scale.
 */
export function reservationSteps(
  current: number,
  room: number | null,
): number[] {
  return stepsWith(MEMORY_STEPS_MB, {
    min: MIN_MEMORY_MB,
    // The smallest reservation stays on the scale even on a full host.
    max:
      room === null
        ? MAX_MEMORY_MB
        : Math.max(MIN_MEMORY_MB, Math.min(room, MAX_MEMORY_MB)),
    include: [current],
  });
}

/**
 * Ceiling steps: from the reservation up to `MAX_MEMORY_MB`, with the
 * reservation itself, the derived automatic ceiling and `current` on it.
 */
export function ceilingSteps(
  reservationMb: number,
  current: number | null,
): number[] {
  return stepsWith(MEMORY_STEPS_MB, {
    min: reservationMb,
    max: MAX_MEMORY_MB,
    include: [
      reservationMb,
      deriveMemoryCeilingMb(reservationMb),
      ...(current !== null && current >= reservationMb ? [current] : []),
    ],
  });
}

/** 0.25 to `max` in quarter cores, with `current` on the scale. */
export function cpuSteps(current: number, max = DEFAULT_CPU_LIMIT): number[] {
  const base: number[] = [];
  for (let step = CPU_STEP; step <= max + 1e-9; step += CPU_STEP) {
    base.push(Math.round(step * 100) / 100);
  }
  return stepsWith(base, { min: CPU_STEP, max, include: [current] });
}

/** What a container is killed at: the manual ceiling, else the derived one. */
export function effectiveCeilingMb(values: ResourceValues): number {
  return (
    values.memoryLimitMb ?? deriveMemoryCeilingMb(values.memoryReservationMb)
  );
}

/**
 * A new reservation applied to the values. A manual ceiling below it rises
 * to it, since the API refuses a ceiling under the reservation.
 */
export function withReservation(
  values: ResourceValues,
  memoryReservationMb: number,
): ResourceValues {
  const { memoryLimitMb } = values;
  return {
    ...values,
    memoryReservationMb,
    memoryLimitMb:
      memoryLimitMb !== null && memoryLimitMb < memoryReservationMb
        ? memoryReservationMb
        : memoryLimitMb,
  };
}

export interface CapacityInput {
  allocatableMb: number | null;
  /** Every target's reservation, this site's saved one included. */
  committedMb: number;
}

export interface CapacityShare {
  /** Null when the host's capacity is unknown. */
  allocatableMb: number | null;
  othersMb: number;
  thisMb: number;
  /** Others plus this. */
  committedMb: number;
  /** What stays unreserved after this; negative when over. Null when unknown. */
  freeAfterMb: number | null;
  /** The most this site may reserve without over-committing. Null when unknown. */
  roomMb: number | null;
  overMb: number;
}

/**
 * Where this site's reservation sits among everything committed on the host.
 * `savedMb` is this site's reservation already counted in `committedMb` (null
 * for a site that does not exist yet), so it is not counted twice.
 */
export function capacityShare(
  capacity: CapacityInput,
  thisMb: number,
  savedMb: number | null,
): CapacityShare {
  const othersMb = Math.max(0, capacity.committedMb - (savedMb ?? 0));
  const { allocatableMb } = capacity;
  const roomMb =
    allocatableMb === null ? null : Math.max(0, allocatableMb - othersMb);
  const freeAfterMb = roomMb === null ? null : roomMb - thisMb;
  return {
    allocatableMb,
    othersMb,
    thisMb,
    committedMb: othersMb + thisMb,
    freeAfterMb,
    roomMb,
    overMb: freeAfterMb !== null && freeAfterMb < 0 ? -freeAfterMb : 0,
  };
}

function trimmed(value: number, digits: number): string {
  return String(Number(value.toFixed(digits)));
}

/** `512 MB`, `1.5 GB`, `22 GB`: one decimal below 10 GB, whole above. */
export function formatMb(mb: number): string {
  if (!Number.isFinite(mb)) return "—";
  if (Math.abs(mb) < 1_024) return `${Math.round(mb)} MB`;
  const gb = mb / 1_024;
  return `${Math.abs(gb) < 10 ? trimmed(gb, 1) : Math.round(gb)} GB`;
}

/** `0.25 cores`, `1 core`, `4 cores`. */
export function formatCores(cores: number): string {
  if (!Number.isFinite(cores)) return "—";
  const text = trimmed(cores, 2);
  return `${text} ${text === "1" ? "core" : "cores"}`;
}

/**
 * A CPU limit as it behaves: `max` reads as `burst to all 10`; above it the
 * agent clamps, so it says so.
 */
export function cpuValueText(cores: number, max = DEFAULT_CPU_LIMIT): string {
  if (cores === max) return `burst to all ${trimmed(max, 2)}`;
  if (cores > max)
    return `${formatCores(cores)} · clamped to ${trimmed(max, 2)}`;
  return formatCores(cores);
}

/**
 * The share for one site: its own admitted reservation comes out of the same
 * snapshot's breakdown. Without a breakdown its contribution is unknown, so
 * no limit applies.
 */
export function siteCapacityShare(
  capacity: DeployCapacity | undefined,
  siteId: string | null,
  thisMb: number,
): CapacityShare {
  const breakdown = capacity?.siteReservationsMb;
  const contributionKnown = siteId === null || breakdown !== undefined;
  return capacityShare(
    {
      allocatableMb: contributionKnown
        ? (capacity?.allocatableMb ?? null)
        : null,
      committedMb: capacity?.committedMb ?? 0,
    },
    thisMb,
    siteId === null || !breakdown ? null : (breakdown[siteId] ?? 0),
  );
}
