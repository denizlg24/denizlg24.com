import type { Judgement } from "../talk/topics";
import type { NewsItem } from "./types";

export type JudgedStory = NewsItem & { judgement: Judgement | null };

const HALF_LIFE_HOURS = 18;

/**
 * How much a story matters now: news that could move the price first, then
 * what several sources carried, fading with age. Publishers give no votes, so
 * nothing here is a count of readers.
 */
export function importance(story: JudgedStory, now = Date.now()): number {
  const { judgement } = story;
  const weight =
    1 +
    (judgement?.material ? 4 : 0) +
    (judgement?.stance && judgement.stance !== "neutral" ? 1 : 0) +
    Math.min((story.reports ?? 1) - 1, 3);
  const filler = judgement?.material === false || judgement?.topic === "noise";
  const hours = Math.max(0, now / 1000 - story.time) / 3600;
  return (filler ? 0.3 : 1) * weight * 0.5 ** (hours / HALF_LIFE_HOURS);
}
