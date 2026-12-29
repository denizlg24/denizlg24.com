import { describe, expect, test } from "bun:test";
import {
  type JudgedPost,
  type Judgement,
  stanceOf,
  summarizeTopics,
} from "./topics";

const judged = (judgement: Partial<Judgement>): Judgement => ({
  topic: null,
  stance: null,
  material: null,
  ...judgement,
});

const post = (id: string, overrides: Partial<JudgedPost> = {}): JudgedPost => ({
  id,
  text: `Post ${id}`,
  time: "2026-12-29T10:00:00Z",
  author: "someone",
  likes: 0,
  replies: 0,
  tag: null,
  symbols: ["NVDA"],
  url: `https://example.com/${id}`,
  judgement: null,
  ...overrides,
});

const on = (
  topic: Judgement["topic"],
  id: string,
  overrides: Partial<JudgedPost> = {},
) => post(id, { judgement: judged({ topic }), ...overrides });

describe("the stance of a post", () => {
  test("the author's tag wins over the reading", () => {
    expect(
      stanceOf(
        post("a", { tag: "bearish", judgement: judged({ stance: "bullish" }) }),
      ),
    ).toBe("bearish");
    expect(
      stanceOf(
        post("b", { tag: "bullish", judgement: judged({ stance: "neutral" }) }),
      ),
    ).toBe("bullish");
  });

  test("a tag is enough without a reading", () => {
    expect(stanceOf(post("a", { tag: "bullish" }))).toBe("bullish");
  });

  test("an untagged post has the stance it was read as", () => {
    for (const stance of ["bullish", "bearish", "neutral"] as const)
      expect(stanceOf(post("a", { judgement: judged({ stance }) }))).toBe(
        stance,
      );
  });

  test("is null with neither", () => {
    expect(stanceOf(post("a"))).toBeNull();
    expect(stanceOf(post("b", { judgement: judged({}) }))).toBeNull();
  });
});

describe("what posts are about", () => {
  test("no posts give no topics", () => {
    expect(summarizeTopics([])).toEqual([]);
  });

  test("posts that all say nothing give no topics", () => {
    expect(
      summarizeTopics([
        post("unread", { likes: 5 }),
        on(null, "undecided", { likes: 5 }),
        on("noise", "joke", { likes: 5, tag: "bullish" }),
      ]),
    ).toEqual([]);
  });

  test("posts that say nothing do not dilute the shares", () => {
    const topics = summarizeTopics([
      on("results", "a"),
      on("noise", "b"),
      post("c"),
      on("results", "d"),
      on(null, "e"),
      on("macro", "f"),
      on("results", "g"),
    ]);
    expect(topics.map(({ topic, posts }) => [topic, posts])).toEqual([
      ["results", 3],
      ["macro", 1],
    ]);
    expect(topics.map(({ share }) => share)).toEqual([0.75, 0.25]);
  });

  test("shares add up to 1 when they do not divide evenly", () => {
    const topics = summarizeTopics([
      on("results", "a"),
      on("macro", "b"),
      on("legal", "c"),
      on("chart", "d"),
      on("chart", "e"),
      on("deals", "f"),
      on("analyst", "g"),
    ]);
    expect(topics[0]?.share).toBeCloseTo(2 / 7, 10);
    expect(topics.reduce((total, { share }) => total + share, 0)).toBeCloseTo(
      1,
      10,
    );
  });

  test("counts stances by the tag first, and neutral as neither", () => {
    const reading = (stance: Judgement["stance"]) =>
      judged({ topic: "squeeze", stance });
    const [topic] = summarizeTopics([
      post("a", { judgement: reading("bullish") }),
      post("b", { judgement: reading("bullish"), tag: "bearish" }),
      post("c", { judgement: reading("bearish") }),
      post("d", { judgement: reading("neutral") }),
      post("e", { judgement: reading(null) }),
      post("f", { judgement: reading(null), tag: "bearish" }),
    ]);
    expect(topic?.posts).toBe(6);
    expect(topic?.bullish).toBe(1);
    expect(topic?.bearish).toBe(3);
  });

  test("adds up likes and shows the best-liked post", () => {
    const best = on("business", "b", { likes: 9 });
    const [topic] = summarizeTopics([
      on("business", "a", { likes: 4 }),
      best,
      on("business", "c", { likes: 2 }),
    ]);
    expect(topic?.likes).toBe(15);
    expect(topic?.top).toEqual(best);
  });

  test("the earlier of two equally liked posts is shown", () => {
    const [topic] = summarizeTopics([
      on("business", "a", { likes: 1, time: "2026-12-29T08:00:00Z" }),
      on("business", "b", { likes: 7, time: "2026-12-29T09:00:00Z" }),
      on("business", "c", { likes: 7, time: "2026-12-29T10:00:00Z" }),
    ]);
    expect(topic?.top.id).toBe("b");
  });

  test("a topic nobody liked still shows a post", () => {
    const [topic] = summarizeTopics([on("legal", "a")]);
    expect(topic?.likes).toBe(0);
    expect(topic?.top.id).toBe("a");
  });

  test("most posts come first, then most likes", () => {
    const topics = summarizeTopics([
      on("legal", "a", { likes: 100 }),
      on("macro", "b", { likes: 1 }),
      on("macro", "c", { likes: 1 }),
      on("deals", "d", { likes: 3 }),
      on("deals", "e", { likes: 2 }),
      on("chart", "f"),
      on("chart", "g"),
      on("chart", "h"),
    ]);
    expect(topics.map(({ topic }) => topic)).toEqual([
      "chart",
      "deals",
      "macro",
      "legal",
    ]);
  });

  test("leaves the posts it was given as they were", () => {
    const posts = [
      on("macro", "a", { likes: 1 }),
      on("chart", "b", { likes: 5 }),
      on("chart", "c", { likes: 9 }),
    ];
    const before = structuredClone(posts);
    summarizeTopics(posts);
    expect(posts).toEqual(before);
  });
});
