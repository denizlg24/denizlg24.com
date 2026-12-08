import { MAX_MEMORY_MB } from "@repo/schemas/cloud";
import { MEMORY_STEPS_MB } from "./resource-scale";

/** Memory values that carry a ruler label, when they are on the scale. */
export const MEMORY_MAJORS_MB: readonly number[] = [
  64, 256, 1_024, 4_096, 16_384, 32_768,
];

/**
 * Where `value` sits along `steps` as 0–1, with the steps evenly spaced (the
 * ruler is drawn by step, not by magnitude). Between two steps it is linear
 * between their positions; below the first is 0, above the last is 1, and a
 * single-step scale is 0.
 */
export function scaleFraction(steps: readonly number[], value: number): number {
  const last = steps.length - 1;
  const first = steps[0];
  const top = steps[last];
  if (first === undefined || top === undefined || last === 0) return 0;
  if (value <= first) return 0;
  if (value >= top) return 1;
  for (let index = 0; index < last; index++) {
    const low = steps[index] ?? 0;
    const high = steps[index + 1] ?? low;
    if (value >= low && value <= high) {
      const within = high === low ? 0 : (value - low) / (high - low);
      return (index + within) / last;
    }
  }
  return 1;
}

/**
 * Which of `fractions` (ascending positions 0–1) keep a label so that no two
 * kept labels are closer than `minGap`: every one, else every 2nd, 3rd, …
 * counted back from the last, so the top of the scale is always labelled.
 * Returns the kept indices, ascending; a single fraction is always kept.
 */
export function thinLabels(
  fractions: readonly number[],
  minGap: number,
): number[] {
  const count = fractions.length;
  for (let stride = 1; stride <= Math.max(count, 1); stride++) {
    const kept: number[] = [];
    for (let index = count - 1; index >= 0; index -= stride)
      kept.unshift(index);
    const fits = kept.every((index, position) => {
      const previous = kept[position - 1];
      return (
        previous === undefined ||
        (fractions[index] ?? 0) - (fractions[previous] ?? 0) >= minGap
      );
    });
    if (fits) return kept;
  }
  return count > 0 ? [count - 1] : [];
}

export interface RulerTick {
  value: number;
  /** 0–1 along the ruler. */
  fraction: number;
  major: boolean;
  /** Null for minor ticks and for majors thinned out at this width. */
  label: string | null;
  current: boolean;
}

/**
 * One tick per step. Steps in `majors` are major; their labels (from
 * `format`) are thinned with `thinLabels` at `minLabelGap`. The step equal to
 * `current` is flagged.
 */
export function rulerTicks(
  steps: readonly number[],
  {
    majors,
    current,
    format,
    minLabelGap,
  }: {
    majors: (value: number) => boolean;
    current: number | null;
    format: (value: number) => string;
    minLabelGap: number;
  },
): RulerTick[] {
  const ticks = steps.map((value) => ({
    value,
    fraction: scaleFraction(steps, value),
    major: majors(value),
  }));
  const majorIndices = ticks.flatMap((tick, index) =>
    tick.major ? [index] : [],
  );
  const kept = new Set(
    thinLabels(
      majorIndices.map((index) => ticks[index]?.fraction ?? 0),
      minLabelGap,
    ).map((position) => majorIndices[position]),
  );
  return ticks.map((tick, index) => ({
    ...tick,
    label: kept.has(index) ? format(tick.value) : null,
    current: current !== null && tick.value === current,
  }));
}

export function isMemoryMajor(mb: number): boolean {
  return MEMORY_MAJORS_MB.includes(mb);
}

export function isWholeCore(cores: number): boolean {
  return Number.isInteger(cores);
}

/** Ruler labels: `64M`, `768M`, `1G`, `1.5G`, `32G`. */
export function shortMb(mb: number): string {
  if (mb < 1_024) return `${Math.round(mb)}M`;
  return `${Number((mb / 1_024).toFixed(1))}G`;
}

/**
 * The value a pick lands on when only `allowed` values may be chosen: the
 * pick itself when allowed, else the largest allowed value at or below it,
 * else the smallest allowed value. Null when nothing is allowed.
 */
export function clampToAllowed(
  allowed: readonly number[],
  pick: number,
): number | null {
  if (allowed.includes(pick)) return pick;
  let best: number | null = null;
  for (const value of allowed) {
    if (value <= pick && (best === null || value > best)) best = value;
  }
  if (best !== null) return best;
  return allowed.length > 0 ? Math.min(...allowed) : null;
}

/**
 * The top of the reservation ruler: the first memory step at or above what
 * the host can allocate, so the part other sites hold is on the scale. Every
 * step up to `MAX_MEMORY_MB` when the capacity is unknown or above them all.
 */
export function memoryScaleTop(
  allocatableMb: number | null,
  steps: readonly number[] = MEMORY_STEPS_MB,
): number {
  if (allocatableMb === null) return MAX_MEMORY_MB;
  return steps.find((step) => step >= allocatableMb) ?? MAX_MEMORY_MB;
}
