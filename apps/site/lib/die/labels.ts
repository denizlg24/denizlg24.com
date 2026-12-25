/** All sizes are relative to the font size. */
const PAD_X = 0.3;
const PAD_Y = 0.27;
const LINE_GAP = 0.24;

const MAX_FONT = 132;
const MIN_FONT = 12;
/** Shares of the block's height: one letter, and the whole plate. */
const FONT_SHARE = 0.24;
const PLATE_SHARE = 0.5;
/** A second line has to make the letters this much larger to be worth it. */
const WRAP_GAIN = 1.2;

export interface LabelMetrics {
  /** Width of a line at font size 1. */
  width: (line: string) => number;
  /** Height of a capital at font size 1. */
  capHeight: number;
}

export interface LabelLayout {
  fontSize: number;
  /** The plate sits in the block's lower left corner. */
  plateWidth: number;
  plateHeight: number;
  /** Baselines from the block's lower left corner, `y` upwards. */
  lines: { text: string; x: number; y: number }[];
}

function fit(
  lines: readonly string[],
  width: number,
  height: number,
  metrics: LabelMetrics,
) {
  const across = Math.max(...lines.map(metrics.width)) + 2 * PAD_X;
  const down =
    lines.length * metrics.capHeight +
    (lines.length - 1) * LINE_GAP +
    2 * PAD_Y;
  const fontSize = Math.min(
    MAX_FONT,
    height * FONT_SHARE,
    width / across,
    (height * PLATE_SHARE) / down,
  );
  return { lines, across, down, fontSize };
}

/** The largest way to write `text` inside a block, or null when none is legible. */
export function layoutLabel(
  text: string,
  width: number,
  height: number,
  metrics: LabelMetrics,
): LabelLayout | null {
  const words = text.split(" ");
  const wrapped = words
    .slice(1)
    .map((_, index) =>
      fit(
        [words.slice(0, index + 1).join(" "), words.slice(index + 1).join(" ")],
        width,
        height,
        metrics,
      ),
    );
  const single = fit([text], width, height, metrics);
  const best = wrapped.reduce(
    (kept, next) =>
      next.fontSize > Math.max(kept.fontSize, single.fontSize * WRAP_GAIN)
        ? next
        : kept,
    single,
  );
  const { fontSize, across, down, lines } = best;
  if (fontSize < MIN_FONT) return null;
  return {
    fontSize,
    plateWidth: across * fontSize,
    plateHeight: down * fontSize,
    lines: lines.map((line, index) => ({
      text: line,
      x: PAD_X * fontSize,
      y:
        (PAD_Y + (lines.length - 1 - index) * (metrics.capHeight + LINE_GAP)) *
        fontSize,
    })),
  };
}
