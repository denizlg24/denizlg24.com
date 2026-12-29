import { z } from "zod";

/** Mirrors apps/markets-relay/src/data/alt/social/types.ts; there is no workspace link between them. */

const nullable = z.number().nullable();

/** One day of StockTwits' own indices for a ticker. */
export const socialDaySchema = z.object({
  date: z.string(),
  /** Percent of the tagged posts that are bullish, 0 to 100. */
  bullish: nullable,
  /** StockTwits' message volume score; its scale is StockTwits' own. */
  activity: nullable,
  /** Change in message volume on the day before, percent. */
  activityChange: nullable,
});
export type SocialDay = z.infer<typeof socialDaySchema>;

export const socialTickerSchema = z.object({
  symbol: z.string(),
  /** Oldest first, about 60 days. */
  days: z.array(socialDaySchema),
});
export type SocialTicker = z.infer<typeof socialTickerSchema>;

export const socialRowSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  kind: z.string().nullable(),
  /** Place on the trending list; null for the market gauges. */
  rank: nullable,
  score: nullable,
  watchers: nullable,
  /** StockTwits' own line on why it is trending. */
  why: z.string().nullable(),
  bullish: nullable,
  /** Mean of the seven days before the latest one. */
  bullishWeek: nullable,
  activity: nullable,
  activityChange: nullable,
});
export type SocialRow = z.infer<typeof socialRowSchema>;
export const socialBoardSchema = z.object({
  market: z.array(socialRowSchema),
  trending: z.array(socialRowSchema),
});
export type SocialBoard = z.infer<typeof socialBoardSchema>;

export const socialPostSchema = z.object({
  id: z.string(),
  text: z.string(),
  time: z.string(),
  author: z.string(),
  likes: z.number(),
  replies: z.number(),
  /** The author's own tag; most posts have none. */
  tag: z.enum(["bullish", "bearish"]).nullable(),
  symbols: z.array(z.string()),
  url: z.string(),
});
export type SocialPost = z.infer<typeof socialPostSchema>;
export const socialPostsSchema = z.object({
  symbol: z.string().nullable(),
  posts: z.array(socialPostSchema),
});
export type SocialPosts = z.infer<typeof socialPostsSchema>;

/** ApeWisdom's reading of the last day of Reddit comments on a ticker. */
export const wsbTalkSchema = z.object({
  symbol: z.string(),
  mentions: nullable,
  users: nullable,
  upvotes: nullable,
  /** Percent of comments it reads as positive. */
  positive: nullable,
  wsbPositive: nullable,
  keywords: z.array(z.object({ word: z.string(), count: z.number() })),
});
export type WsbTalk = z.infer<typeof wsbTalkSchema>;
export const wsbTalkBoardSchema = z.object({ rows: z.array(wsbTalkSchema) });
export type WsbTalkBoard = z.infer<typeof wsbTalkBoardSchema>;
