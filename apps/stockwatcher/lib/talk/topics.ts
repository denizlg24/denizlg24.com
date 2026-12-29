import { z } from "zod";
import type { SocialPost } from "../alt/social/types";

/** What a post or a headline can be about, with how the judge tells them apart. */
export const topics = {
  results: {
    label: "Results & guidance",
    is: "Company results, sales, margins or guidance",
  },
  business: {
    label: "Products & customers",
    is: "A product, contract, customer, partner or how the business runs",
  },
  deals: {
    label: "Deals & capital",
    is: "A merger, stake, share sale, index inclusion, buyback, dividend or debt",
  },
  analyst: {
    label: "Analysts & valuation",
    is: "An analyst rating, a price target or what the shares are worth",
  },
  macro: {
    label: "Economy & policy",
    is: "Interest rates, the economy, trade or government policy",
  },
  legal: {
    label: "Legal & regulation",
    is: "A lawsuit, an investigation or a regulator's decision",
  },
  squeeze: {
    label: "Shorts & options",
    is: "Short sellers, a short squeeze or options positions",
  },
  chart: {
    label: "Price action",
    is: "The share price, chart levels or trading volume, with no other reason given",
  },
  noise: {
    label: "Nothing specific",
    is: "Nothing to learn from: a joke, an insult, a slogan, a promotion or something unrelated",
  },
} as const;
export type Topic = keyof typeof topics;
export const topicKeys = Object.keys(topics) as [Topic, ...Topic[]];

export const stances = ["bullish", "bearish", "neutral"] as const;
export type Stance = (typeof stances)[number];

/** Null where the judge could not decide. */
export const judgementSchema = z.object({
  topic: z.enum(topicKeys).nullable(),
  stance: z.enum(stances).nullable(),
  /** Whether it could move the share price; headlines only. */
  material: z.boolean().nullable(),
});
export type Judgement = z.infer<typeof judgementSchema>;

export type JudgedPost = SocialPost & { judgement: Judgement | null };

/** The author's own tag says more than a reading of the text. */
export const stanceOf = (post: JudgedPost): Stance | null =>
  post.tag ?? post.judgement?.stance ?? null;

export type TopicSummary = {
  topic: Topic;
  posts: number;
  /** Of the posts that say something, 0 to 1. */
  share: number;
  bullish: number;
  bearish: number;
  likes: number;
  /** The best-liked post on it. */
  top: JudgedPost;
};

/** What the posts are about, most discussed first. Posts that say nothing are left out. */
export function summarizeTopics(posts: JudgedPost[]): TopicSummary[] {
  const groups = new Map<Topic, JudgedPost[]>();
  for (const post of posts) {
    const topic = post.judgement?.topic;
    if (!topic || topic === "noise") continue;
    groups.set(topic, [...(groups.get(topic) ?? []), post]);
  }
  const said = [...groups.values()].reduce((sum, list) => sum + list.length, 0);
  return [...groups]
    .map(([topic, list]): TopicSummary => {
      const [first, ...rest] = list;
      return {
        topic,
        posts: list.length,
        share: list.length / said,
        bullish: list.filter((post) => stanceOf(post) === "bullish").length,
        bearish: list.filter((post) => stanceOf(post) === "bearish").length,
        likes: list.reduce((sum, post) => sum + post.likes, 0),
        top: rest.reduce(
          (best, post) => (post.likes > best.likes ? post : best),
          first,
        ),
      };
    })
    .sort((a, b) => b.posts - a.posts || b.likes - a.likes);
}

export type Talk = {
  posts: JudgedPost[];
  topics: TopicSummary[];
  /** Posts the judge has not read yet; asking again brings more. */
  pending: number;
  /** False where no model is available, so topics stay empty. */
  judged: boolean;
  source: string;
  fetchedAt: number;
  stale: boolean;
};
