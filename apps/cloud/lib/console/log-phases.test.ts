import { describe, expect, test } from "bun:test";

import {
  BUILD_PHASES,
  detectPhases,
  PHASE_LABEL,
  type PhaseSpan,
  phaseAt,
} from "./log-phases";

const CLONE = "Cloning into '/work/shortn-web'...";
const INSTALL = "Installing dependencies: bun install --frozen-lockfile";
const BUILD = "Building: bun run build";
const PUSH = "#12 exporting to image";
const DEPLOY =
  "[agent 2026-12-06T10:00:00.000Z] health check http://127.0.0.1:41234/api/health";
const DEPLOY_OK = "[agent 2026-12-06T10:00:02.000Z] healthy (HTTP 200)";
const NOISE = "  ok";

describe("BUILD_PHASES", () => {
  test("runs clone, install, build, push, deploy", () => {
    expect([...BUILD_PHASES]).toEqual([
      "clone",
      "install",
      "build",
      "push",
      "deploy",
    ]);
  });

  test.each([...BUILD_PHASES])("%s has a label", (phase) => {
    expect(PHASE_LABEL[phase].trim().length).toBeGreaterThan(0);
  });
});

describe("detectPhases", () => {
  test("a full build log splits into all five phases", () => {
    const texts = [
      CLONE, // 0
      NOISE,
      INSTALL, // 2
      NOISE,
      NOISE,
      BUILD, // 5
      NOISE,
      PUSH, // 7
      DEPLOY, // 8
      DEPLOY_OK,
    ];
    expect(detectPhases(texts)).toEqual([
      { phase: "clone", start: 0, end: 2 },
      { phase: "install", start: 2, end: 5 },
      { phase: "build", start: 5, end: 7 },
      { phase: "push", start: 7, end: 8 },
      { phase: "deploy", start: 8, end: 10 },
    ]);
  });

  test("lines before the first phase belong to no span", () => {
    const texts = [NOISE, NOISE, CLONE, NOISE, BUILD, NOISE];
    expect(detectPhases(texts)).toEqual([
      { phase: "clone", start: 2, end: 4 },
      { phase: "build", start: 4, end: 6 },
    ]);
  });

  test("a skipped phase is simply absent", () => {
    expect(detectPhases([CLONE, NOISE, BUILD, NOISE, DEPLOY])).toEqual([
      { phase: "clone", start: 0, end: 2 },
      { phase: "build", start: 2, end: 4 },
      { phase: "deploy", start: 4, end: 5 },
    ]);
  });

  test("a later mention of an earlier phase does not reopen it", () => {
    const texts = [CLONE, INSTALL, BUILD, CLONE, INSTALL, NOISE, PUSH];
    expect(detectPhases(texts)).toEqual([
      { phase: "clone", start: 0, end: 1 },
      { phase: "install", start: 1, end: 2 },
      { phase: "build", start: 2, end: 6 },
      { phase: "push", start: 6, end: 7 },
    ]);
  });

  test("a repeated mention of the current phase does not open a second span", () => {
    expect(detectPhases([BUILD, BUILD, NOISE, DEPLOY, DEPLOY_OK])).toEqual([
      { phase: "build", start: 0, end: 3 },
      { phase: "deploy", start: 3, end: 5 },
    ]);
  });

  test("an earlier phase appearing after a later one does not open", () => {
    expect(detectPhases([BUILD, CLONE, NOISE, PUSH])).toEqual([
      { phase: "build", start: 0, end: 3 },
      { phase: "push", start: 3, end: 4 },
    ]);
  });

  test("a single recognised phase is no outline", () => {
    expect(detectPhases([NOISE, CLONE, NOISE, NOISE])).toEqual([]);
  });

  test("an earlier phase after a single later one still leaves one phase", () => {
    expect(detectPhases([BUILD, CLONE, INSTALL])).toEqual([]);
  });

  test("no recognised phase is no outline", () => {
    expect(detectPhases([NOISE, NOISE])).toEqual([]);
  });

  test("an empty log is no outline", () => {
    expect(detectPhases([])).toEqual([]);
  });

  test("spans are contiguous, ordered and end at the log's end", () => {
    const texts = [NOISE, CLONE, NOISE, INSTALL, BUILD, NOISE, PUSH, DEPLOY];
    const spans = detectPhases(texts);
    expect(spans.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < spans.length; i += 1) {
      expect(spans[i]?.start).toBe(spans[i - 1]?.end ?? -1);
      expect(BUILD_PHASES.indexOf(spans[i]?.phase ?? "clone")).toBeGreaterThan(
        BUILD_PHASES.indexOf(spans[i - 1]?.phase ?? "deploy"),
      );
    }
    expect(spans.at(-1)?.end).toBe(texts.length);
  });
});

describe("phaseAt", () => {
  const spans: PhaseSpan[] = [
    { phase: "clone", start: 2, end: 4 },
    { phase: "build", start: 4, end: 9 },
    { phase: "deploy", start: 9, end: 12 },
  ];

  test("a row before the first span is in none", () => {
    expect(phaseAt(spans, 0)).toBe(-1);
    expect(phaseAt(spans, 1)).toBe(-1);
  });

  test("a span's first row is in it", () => {
    expect(phaseAt(spans, 2)).toBe(0);
    expect(phaseAt(spans, 4)).toBe(1);
    expect(phaseAt(spans, 9)).toBe(2);
  });

  test("a span's last row is in it", () => {
    expect(phaseAt(spans, 3)).toBe(0);
    expect(phaseAt(spans, 8)).toBe(1);
    expect(phaseAt(spans, 11)).toBe(2);
  });

  test("a row at or past the last span's end is in none", () => {
    expect(phaseAt(spans, 12)).toBe(-1);
    expect(phaseAt(spans, 100)).toBe(-1);
  });

  test("no spans means no phase", () => {
    expect(phaseAt([], 0)).toBe(-1);
  });

  test("agrees with detectPhases for every row", () => {
    const texts = [NOISE, CLONE, INSTALL, NOISE, BUILD, PUSH, NOISE, DEPLOY];
    const detected = detectPhases(texts);
    for (let row = 0; row < texts.length; row += 1) {
      const expected = detected.findIndex(
        (span) => row >= span.start && row < span.end,
      );
      expect(phaseAt(detected, row)).toBe(expected);
    }
  });
});
