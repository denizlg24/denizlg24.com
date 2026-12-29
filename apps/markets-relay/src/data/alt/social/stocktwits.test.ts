import { describe, expect, test } from "bun:test";
import {
  fromStocktwits,
  mergeLiked,
  socialArticles,
  socialDays,
  socialPosts,
  symbolParam,
  toStocktwits,
  withIndices,
} from "./stocktwits";
import type { SocialDay, SocialPost } from "./types";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 29, 12);

const SPELLINGS: [yahoo: string, stocktwits: string][] = [
  ["AAPL", "AAPL"],
  ["BRK-B", "BRK.B"],
  ["BF-A", "BF.A"],
  ["BTC-USD", "BTC.X"],
  ["DOGE-USD", "DOGE.X"],
];

describe("ticker spelling", () => {
  test.each(SPELLINGS)("%s is %s on StockTwits", (yahoo, stocktwits) => {
    expect(toStocktwits(yahoo)).toBe(stocktwits);
  });

  test.each(SPELLINGS)("reads %s back from %s", (yahoo, stocktwits) => {
    expect(fromStocktwits(stocktwits)).toBe(yahoo);
  });

  test.each(["SAP.DE", "VOD.L", "^GSPC", "ES=F"])(
    "%s is not covered",
    (symbol) => {
      expect(toStocktwits(symbol)).toBeNull();
    },
  );
});

describe("socialDays", () => {
  test("joins both bodies by day, oldest first", () => {
    const days = socialDays(
      {
        data: [
          { timestamp: "2026-12-03", bullish: 70 },
          { timestamp: "2026-12-01", bullish: 50 },
          { timestamp: "2026-12-02", bullish: 60 },
        ],
      },
      {
        data: [
          { timestamp: "2026-12-02", volume_score: 22, volume_change: -5.5 },
          { timestamp: "2026-12-03", volume_score: 33, volume_change: 12 },
          { timestamp: "2026-12-01", volume_score: 11, volume_change: 0 },
        ],
      },
    );
    expect(days).toEqual([
      { date: "2026-12-01", bullish: 50, activity: 11, activityChange: 0 },
      { date: "2026-12-02", bullish: 60, activity: 22, activityChange: -5.5 },
      { date: "2026-12-03", bullish: 70, activity: 33, activityChange: 12 },
    ]);
  });

  test("keeps a day that only one body has, in date order", () => {
    const days = socialDays(
      { data: [{ timestamp: "2026-12-02", bullish: 60 }] },
      {
        data: [{ timestamp: "2026-12-01", volume_score: 11, volume_change: 3 }],
      },
    );
    expect(days).toEqual([
      { date: "2026-12-01", bullish: null, activity: 11, activityChange: 3 },
      {
        date: "2026-12-02",
        bullish: 60,
        activity: null,
        activityChange: null,
      },
    ]);
  });

  test("turns null, missing and non-numeric figures into null", () => {
    const days = socialDays(
      {
        data: [
          { timestamp: "2026-12-01", bullish: null },
          { timestamp: "2026-12-02" },
          { timestamp: "2026-12-03", bullish: "n/a" },
        ],
      },
      {
        data: [
          { timestamp: "2026-12-01", volume_score: 5, volume_change: null },
          { timestamp: "2026-12-02", volume_score: "n/a", volume_change: 4 },
          { timestamp: "2026-12-03" },
        ],
      },
    );
    expect(days).toEqual([
      { date: "2026-12-01", bullish: null, activity: 5, activityChange: null },
      { date: "2026-12-02", bullish: null, activity: null, activityChange: 4 },
      {
        date: "2026-12-03",
        bullish: null,
        activity: null,
        activityChange: null,
      },
    ]);
  });

  test("keeps a real zero", () => {
    expect(
      socialDays(
        { data: [{ timestamp: "2026-12-01", bullish: 0 }] },
        {
          data: [
            { timestamp: "2026-12-01", volume_score: 0, volume_change: 0 },
          ],
        },
      ),
    ).toEqual([
      { date: "2026-12-01", bullish: 0, activity: 0, activityChange: 0 },
    ]);
  });

  test("has no days when both bodies are empty", () => {
    expect(socialDays({ data: [] }, { data: [] })).toEqual([]);
  });
});

describe("withIndices", () => {
  const row: Parameters<typeof withIndices>[0] = {
    symbol: "NVDA",
    name: "NVIDIA",
    kind: "Stock",
    rank: 1,
    score: 9.5,
    watchers: 600_000,
    why: "Earnings tonight",
  };

  const day = (
    date: number,
    bullish: number | null,
    activity: number | null = null,
    activityChange: number | null = null,
  ): SocialDay => ({
    date: `2026-12-${String(date).padStart(2, "0")}`,
    bullish,
    activity,
    activityChange,
  });

  test("adds the latest figures and keeps the row", () => {
    expect(
      withIndices(row, [
        day(1, 40, 10, 1),
        day(2, 60, 20, 2),
        day(3, 75, 30, 3),
      ]),
    ).toEqual({
      ...row,
      bullish: 75,
      bullishWeek: 50,
      activity: 30,
      activityChange: 3,
    });
  });

  test("averages only the seven days before the latest", () => {
    const days = [
      day(1, 100),
      ...[10, 20, 30, 40, 50, 60, 70].map((value, i) => day(i + 2, value)),
      day(9, 90),
    ];
    const result = withIndices(row, days);
    expect(result.bullish).toBe(90);
    expect(result.bullishWeek).toBeCloseTo(280 / 7, 6);
  });

  test("leaves days without a bullish figure out of the mean", () => {
    const result = withIndices(row, [
      day(1, 40),
      day(2, null),
      day(3, 60),
      day(4, 80),
    ]);
    expect(result.bullishWeek).toBeCloseTo(50, 6);
  });

  test("takes bullish and activity each from its own latest day", () => {
    const result = withIndices(row, [
      day(1, 40, 10, 1),
      day(2, 60, 20, 2),
      day(3, null, 30, 3),
      day(4, 70, null, 99),
      day(5, null, null, null),
    ]);
    expect(result.bullish).toBe(70);
    expect(result.bullishWeek).toBeCloseTo(50, 6);
    expect(result.activity).toBe(30);
    expect(result.activityChange).toBe(3);
  });

  test("does not borrow an older change for the latest activity", () => {
    const result = withIndices(row, [day(1, 40, 10, 8), day(2, 60, 20, null)]);
    expect(result.activity).toBe(20);
    expect(result.activityChange).toBeNull();
  });

  test("has no week mean when only one day has a figure", () => {
    const result = withIndices(row, [day(1, null), day(2, 60)]);
    expect(result.bullish).toBe(60);
    expect(result.bullishWeek).toBeNull();
  });

  test("reads zero as a figure", () => {
    const result = withIndices(row, [day(1, 0, 5, 5), day(2, 0, 0, 0)]);
    expect(result).toEqual({
      ...row,
      bullish: 0,
      bullishWeek: 0,
      activity: 0,
      activityChange: 0,
    });
  });

  test("is all null without days", () => {
    expect(withIndices(row, [])).toEqual({
      ...row,
      bullish: null,
      bullishWeek: null,
      activity: null,
      activityChange: null,
    });
  });
});

describe("socialPosts", () => {
  const message = (id: number, body: string) => ({
    id,
    body,
    created_at: "2026-12-29T10:15:00Z",
    user: { username: "trader" },
  });

  test("reads a full message", () => {
    const [post, ...rest] = socialPosts({
      messages: [
        {
          ...message(600123456, "$NVDA to the moon"),
          likes: { total: 12 },
          conversation: { replies: 4 },
          symbols: [
            { symbol: "NVDA" },
            { symbol: "BTC.X" },
            { symbol: "BRK.B" },
          ],
          entities: { sentiment: { basic: "Bullish" } },
        },
      ],
    });
    expect(rest).toEqual([]);
    expect(post).toMatchObject({
      id: "600123456",
      text: "$NVDA to the moon",
      author: "trader",
      likes: 12,
      replies: 4,
      tag: "bullish",
      symbols: ["NVDA", "BTC-USD", "BRK-B"],
    });
    expect(Date.parse(post?.time ?? "")).toBe(Date.UTC(2026, 11, 29, 10, 15));
    const url = new URL(post?.url ?? "");
    expect(url.hostname).toMatch(/^(www\.)?stocktwits\.com$/);
    expect(url.pathname).toContain("600123456");
  });

  test("defaults likes, replies, tag and symbols when absent", () => {
    expect(socialPosts({ messages: [message(1, "hello")] })).toMatchObject([
      { id: "1", likes: 0, replies: 0, tag: null, symbols: [] },
    ]);
  });

  test("reads the bearish tag, and null when there is no sentiment", () => {
    const posts = socialPosts({
      messages: [
        { ...message(1, "a"), entities: { sentiment: { basic: "Bearish" } } },
        { ...message(2, "b"), entities: { sentiment: null } },
        { ...message(3, "c"), entities: {} },
      ],
    });
    expect(posts.map((post) => post.tag)).toEqual(["bearish", null, null]);
  });

  test("decodes HTML entities", () => {
    const posts = socialPosts({
      messages: [
        message(1, "It&#39;s &quot;AT&amp;T&quot;"),
        message(2, "P/E &lt; 10 &gt; 5"),
      ],
    });
    expect(posts.map((post) => post.text)).toEqual([
      `It's "AT&T"`,
      "P/E < 10 > 5",
    ]);
  });

  test("decodes an escaped entity only once", () => {
    const [post] = socialPosts({
      messages: [message(1, "write &amp;quot; and &amp;#39;")],
    });
    expect(post?.text).toBe("write &quot; and &#39;");
  });

  test("skips malformed and empty messages, keeping the rest", () => {
    const posts = socialPosts({
      messages: [
        message(1, "first"),
        null,
        "text",
        {},
        { ...message(2, "no author"), user: undefined },
        { ...message(3, "no id"), id: undefined },
        { ...message(4, "no body"), body: undefined },
        message(5, ""),
        message(6, "last"),
      ],
    });
    expect(posts.map((post) => post.id)).toEqual(["1", "6"]);
  });

  test("has no posts when there are no messages", () => {
    expect(socialPosts({ messages: [] })).toEqual([]);
  });
});

describe("mergeLiked", () => {
  const post = (
    id: string,
    likes: number,
    ageMs: number = HOUR,
    text = "post",
  ): SocialPost => ({
    id,
    text,
    time: new Date(NOW - ageMs).toISOString(),
    author: "trader",
    likes,
    replies: 0,
    tag: null,
    symbols: ["NVDA"],
    url: `https://stocktwits.com/trader/message/${id}`,
  });
  const ids = (posts: SocialPost[]) => posts.map(({ id }) => id);

  test("joins both lists, most liked first", () => {
    expect(
      ids(mergeLiked([post("a", 3), post("b", 9)], [post("c", 5)], NOW)),
    ).toEqual(["b", "c", "a"]);
  });

  test("replaces a held post with the one just seen", () => {
    const seen = post("a", 20, HOUR, "seen");
    expect(
      mergeLiked([post("a", 3, HOUR, "held"), post("b", 9)], [seen], NOW),
    ).toEqual([seen, post("b", 9)]);
  });

  test("trusts the fresher count even when it is lower", () => {
    expect(ids(mergeLiked([post("a", 5)], [post("a", 1)], NOW))).toEqual([]);
  });

  test("needs two likes", () => {
    expect(
      ids(mergeLiked([post("a", 1), post("b", 2)], [post("c", 0)], NOW)),
    ).toEqual(["b"]);
  });

  test("drops posts once they are 24 hours old", () => {
    expect(
      ids(
        mergeLiked(
          [post("exactly", 9, 24 * HOUR), post("older", 9, 30 * HOUR)],
          [post("under", 9, 24 * HOUR - 1000)],
          NOW,
        ),
      ),
    ).toEqual(["under"]);
  });

  test("puts the newer post first on equal likes", () => {
    expect(
      ids(
        mergeLiked(
          [post("old", 5, 3 * HOUR), post("new", 5, HOUR)],
          [post("mid", 5, 2 * HOUR)],
          NOW,
        ),
      ),
    ).toEqual(["new", "mid", "old"]);
  });

  test("keeps the 150 most liked", () => {
    const posts = Array.from({ length: 160 }, (_, i) => post(`p${i}`, i + 2));
    const merged = mergeLiked(posts.slice(0, 80), posts.slice(80), NOW);
    expect(ids(merged)).toEqual(
      Array.from({ length: 150 }, (_, i) => `p${159 - i}`),
    );
  });

  test("is unchanged by reading the same page again", () => {
    const seen = [post("a", 3), post("b", 9)];
    const once = mergeLiked([], seen, NOW);
    expect(mergeLiked(once, seen, NOW)).toEqual(once);
  });

  test("is empty without posts", () => {
    expect(mergeLiked([], [], NOW)).toEqual([]);
  });
});

describe("socialArticles", () => {
  const article = {
    sid: "cAbC123",
    headline: "Nvidia climbs",
    summary: "Chips rally.",
    created_at: "2026-12-29T10:00:00Z",
    symbol_codes: ["NVDA", "BTC.X", "BRK.B"],
  };
  const page = (articles: object[]) =>
    `<!doctype html><html><body><div id="__next">News</div><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(
      { props: { pageProps: { articles } } },
    )}</script></body></html>`;
  const link = (sid: string) =>
    `https://stocktwits.com/news-articles/markets/equity/some-slug/${sid}`;
  const sitemap = (...sids: string[]) =>
    `<?xml version="1.0" encoding="UTF-8"?><urlset>${sids
      .map((sid) => `<url><loc>${link(sid)}</loc></url>`)
      .join("")}</urlset>`;

  test("reads an article and takes its link from the sitemap", () => {
    expect(
      socialArticles(page([article]), sitemap("other", "cAbC123")),
    ).toEqual([
      {
        id: "cAbC123",
        title: "Nvidia climbs",
        summary: "Chips rally.",
        time: Date.UTC(2026, 11, 29, 10) / 1000,
        symbols: ["NVDA", "BTC-USD", "BRK-B"],
        url: link("cAbC123"),
      },
    ]);
  });

  test("leaves out articles without a link, a valid date or symbols", () => {
    const articles = [
      { ...article, sid: "unlinked" },
      { ...article, sid: "undated", created_at: "not a date" },
      { ...article, sid: "untagged", symbol_codes: [] },
      { ...article, sid: "good" },
    ];
    expect(
      socialArticles(
        page(articles),
        sitemap("undated", "untagged", "good"),
      ).map(({ id }) => id),
    ).toEqual(["good"]);
  });

  test("does not take the link of an article whose id only ends the same", () => {
    expect(
      socialArticles(page([{ ...article, sid: "C123" }]), sitemap("cAbC123")),
    ).toEqual([]);
  });

  test("has no articles when the page lists none", () => {
    expect(socialArticles(page([]), sitemap("cAbC123"))).toEqual([]);
  });

  test("throws when the page has no data script", () => {
    expect(() =>
      socialArticles("<html><body>Blocked</body></html>", sitemap("cAbC123")),
    ).toThrow();
  });
});

describe("symbolParam", () => {
  const read = (symbol: string) => symbolParam(new URLSearchParams({ symbol }));

  test("trims and upper-cases", () => {
    expect(read("  brk-b ")).toBe("BRK-B");
    expect(read("NVDA")).toBe("NVDA");
  });

  test("throws when missing or blank", () => {
    expect(() => symbolParam(new URLSearchParams())).toThrow();
    expect(() => read("")).toThrow();
    expect(() => read("   ")).toThrow();
  });

  test.each(["A/B", "../X", "NV DA", 'NV"DA', "NV'DA"])(
    "refuses %s",
    (symbol) => {
      expect(() => read(symbol)).toThrow();
    },
  );
});
