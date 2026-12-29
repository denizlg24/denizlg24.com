import "server-only";
import {
  type SocialPost,
  socialPostsSchema,
  type WsbTalk,
  wsbTalkBoardSchema,
  wsbTalkSchema,
} from "../alt/social/types";
import type { AltResult } from "../alt/types";
import { relayDataset } from "../relay-datasets";
import { judge } from "./judge";
import {
  type JudgedPost,
  type Judgement,
  summarizeTopics,
  type Talk,
} from "./topics";

const WAIT_MS = 5_000;
const unread = { known: new Map<string, Judgement>(), pending: 0 };

async function judgePosts(
  posts: SocialPost[],
  about: string | null,
  judged: boolean,
): Promise<{ posts: JudgedPost[]; pending: number }> {
  const { known, pending } = judged
    ? await judge(
        "post",
        posts.map((post) => ({
          id: post.id,
          about: about ?? post.symbols.slice(0, 5).join(", "),
          text: post.text,
        })),
        WAIT_MS,
      )
    : unread;
  return {
    pending,
    posts: posts.map((post) => ({
      ...post,
      judgement: known.get(post.id) ?? null,
    })),
  };
}

/** What StockTwits says about one ticker, or the day's best-liked posts without one. */
export async function stocktwitsTalk(
  symbol: string | null,
  judged: boolean,
): Promise<Talk> {
  const { data, source, fetchedAt, stale } = symbol
    ? await relayDataset("stocktwits.posts", { symbol }, socialPostsSchema)
    : await relayDataset("stocktwits.liked", {}, socialPostsSchema);
  const { posts, pending } = await judgePosts(data.posts, symbol, judged);
  return {
    posts,
    topics: summarizeTopics(posts),
    pending,
    judged,
    source,
    fetchedAt,
    stale,
  };
}

export type RedditTalk = AltResult<{
  rows: (WsbTalk & { judgement: Judgement | null })[];
}>;

/** What Reddit says about one ticker, or about each of WallStreetBets' most mentioned. */
export async function redditTalk(
  symbol: string | null,
  judged: boolean,
): Promise<RedditTalk> {
  const { data, ...meta } = symbol
    ? await relayDataset("wsb.talk", { symbol }, wsbTalkSchema).then(
        (result) => ({ ...result, data: { rows: [result.data] } }),
      )
    : await relayDataset("wsb.talk", {}, wsbTalkBoardSchema);
  const { known } = judged
    ? await judge(
        "keywords",
        data.rows
          .filter((row) => row.keywords.length >= 3)
          .map((row) => ({
            id: row.symbol,
            about: row.symbol,
            text: row.keywords.map((item) => item.word).join(", "),
          })),
        WAIT_MS,
      )
    : unread;
  return {
    ...meta,
    data: {
      rows: data.rows.map((row) => ({
        ...row,
        judgement: known.get(row.symbol) ?? null,
      })),
    },
  };
}
