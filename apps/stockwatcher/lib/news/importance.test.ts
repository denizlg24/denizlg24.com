import { describe, expect, test } from "bun:test";
import type { Judgement } from "../talk/topics";
import { importance, type JudgedStory } from "./importance";

const HOUR = 3_600;
const NOW_SECONDS = 1_798_500_000;
const now = NOW_SECONDS * 1_000;

const judged = (judgement: Partial<Judgement> = {}): Judgement => ({
  topic: "results",
  stance: null,
  material: null,
  ...judgement,
});

const story = (overrides: Partial<JudgedStory> = {}): JudgedStory => ({
  id: "a",
  source: "yahoo",
  publisher: "Publisher",
  title: "Nvidia raises its outlook",
  url: "https://example.com/a",
  time: NOW_SECONDS - HOUR,
  symbols: ["NVDA"],
  judgement: null,
  ...overrides,
});

const scoreOf = (overrides: Partial<JudgedStory> = {}) =>
  importance(story(overrides), now);
const aged = (hours: number, overrides: Partial<JudgedStory> = {}) =>
  scoreOf({ time: NOW_SECONDS - hours * HOUR, ...overrides });

describe("importance of a story", () => {
  test("material news leads, then unjudged, then immaterial", () => {
    const material = scoreOf({ judgement: judged({ material: true }) });
    const unjudged = scoreOf();
    const immaterial = scoreOf({ judgement: judged({ material: false }) });
    expect(material).toBeGreaterThan(unjudged);
    expect(unjudged).toBeGreaterThan(immaterial);
  });

  test("noise ranks below an unjudged story", () => {
    for (const material of [null, false])
      expect(
        scoreOf({ judgement: judged({ topic: "noise", material }) }),
      ).toBeLessThan(scoreOf());
  });

  test("a stance either way ranks above none", () => {
    for (const material of [true, false, null]) {
      const stanced = (stance: Judgement["stance"]) =>
        scoreOf({ judgement: judged({ material, stance }) });
      for (const stance of ["bullish", "bearish"] as const) {
        expect(stanced(stance)).toBeGreaterThan(stanced("neutral"));
        expect(stanced(stance)).toBeGreaterThan(stanced(null));
      }
    }
  });

  test("each further source up to four ranks a story higher", () => {
    const scores = [undefined, 2, 3, 4].map((reports) => scoreOf({ reports }));
    for (const [index, score] of scores.entries())
      if (index > 0) expect(score).toBeGreaterThan(scores[index - 1] ?? 0);
  });

  test("sources beyond four add nothing", () => {
    expect(scoreOf({ reports: 9 })).toBe(scoreOf({ reports: 4 }));
    expect(scoreOf({ reports: 5 })).toBe(scoreOf({ reports: 4 }));
  });

  test("halves every 18 hours, whatever the story", () => {
    const stories: Partial<JudgedStory>[] = [
      {},
      { reports: 3 },
      { judgement: judged({ material: true, stance: "bullish" }) },
      { judgement: judged({ topic: "noise", material: false }) },
    ];
    for (const overrides of stories) {
      const fresh = aged(0, overrides);
      expect(aged(18, overrides) / fresh).toBeCloseTo(1 / 2, 10);
      expect(aged(36, overrides) / fresh).toBeCloseTo(1 / 4, 10);
      expect(aged(27, overrides) / aged(9, overrides)).toBeCloseTo(1 / 2, 10);
    }
  });

  test("an hour older is already lower", () => {
    expect(aged(2)).toBeLessThan(aged(1));
    expect(aged(1)).toBeLessThan(aged(0));
  });

  test("a story dated in the future counts as new", () => {
    expect(aged(-1)).toBe(aged(0));
    expect(aged(-240)).toBe(aged(0));
  });

  test("the least important story a year old is still above zero", () => {
    expect(
      aged(365 * 24, {
        judgement: judged({
          topic: "noise",
          stance: "neutral",
          material: false,
        }),
      }),
    ).toBeGreaterThan(0);
  });
});
