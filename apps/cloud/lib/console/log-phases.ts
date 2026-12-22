export const BUILD_PHASES = [
  "clone",
  "install",
  "build",
  "push",
  "deploy",
] as const;
export type BuildPhase = (typeof BUILD_PHASES)[number];

export const PHASE_LABEL: Record<BuildPhase, string> = {
  clone: "Clone",
  install: "Install",
  build: "Build",
  push: "Image",
  deploy: "Deploy",
};

const PHASE_START: Record<BuildPhase, RegExp> = {
  clone: /\bcloning\b|\bgit (?:clone|fetch|checkout)\b/i,
  install:
    /\b(?:bun|npm|pnpm|yarn) (?:install|ci|i)\b|\bpip install\b|installing dependencies|nixpacks.*install/i,
  build:
    /\b(?:bun|npm|pnpm|yarn) (?:run )?build\b|\bnext build\b|\bturbo (?:run )?build\b|creating an optimized production build/i,
  push: /exporting to image|\bpushing\b|\bnaming to\b|writing image/i,
  deploy:
    /starting container|health ?check|route published|\bis ready\b|draining the previous/i,
};

export interface PhaseSpan {
  phase: BuildPhase;
  /** Row index of the first line of the phase. */
  start: number;
  /** Row index one past its last line. */
  end: number;
}

/**
 * Splits a build log into the steps it recognisably runs through. A phase
 * opens at the first line matching its pattern and only later phases can open
 * after it, so a later mention of an earlier step ("Cloning" in a dependency's
 * output during build) never moves the outline back. Lines before the first
 * recognised phase belong to no span. Fewer than two phases is no outline:
 * an empty list.
 */
export function detectPhases(texts: readonly string[]): PhaseSpan[] {
  const spans: PhaseSpan[] = [];
  let next = 0;
  for (let row = 0; row < texts.length; row += 1) {
    const text = texts[row] ?? "";
    for (
      let candidate = next;
      candidate < BUILD_PHASES.length;
      candidate += 1
    ) {
      const phase = BUILD_PHASES[candidate];
      if (phase === undefined || !PHASE_START[phase].test(text)) continue;
      const open = spans.at(-1);
      if (open) open.end = row;
      spans.push({ phase, start: row, end: texts.length });
      next = candidate + 1;
      break;
    }
  }
  return spans.length >= 2 ? spans : [];
}

/** The span a row falls in, or -1. */
export function phaseAt(spans: readonly PhaseSpan[], row: number): number {
  return spans.findIndex((span) => row >= span.start && row < span.end);
}
