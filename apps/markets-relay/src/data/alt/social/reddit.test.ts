import { describe, expect, test } from "bun:test";
import { parseTalk } from "./reddit";

const PAGE = `<!doctype html><html><head>
<title>NVDA</title>
<style>.Mentions { width: 9999px } .x99 { color: red }</style>
<script>var data = "Mentions 9,999 Upvotes 9,999 mentioning users 9,999 Overall Sentiment 1% Sentiment on WSB 2% Nearby keywords: tracker x99";</script>
</head><body>
<h1>NVDA <small>(last 24h)</small></h1>
<div class="tile"><div>Mentions</div><div>1,234</div></div>
<div class="tile"><div>Upvotes</div><div><b>5,678</b></div></div>
<div class="tile"><div>mentioning users</div><div>900</div></div>
<div class="tile"><span>Overall Sentiment</span><span>66%</span></div>
<div class="tile"><span>Sentiment on WSB</span><span>71%</span></div>
<p>Nearby keywords: <span>Chips <i>x12</i></span> <span>calls <i>x9</i></span> <span>the <i>x40</i></span> <span>fuck <i>x8</i></span> <span>ai <i>x7</i></span></p>
<script>var late = "Mentions 8,888 puts x88";</script>
</body></html>`;

const HEADING = "<h1>NVDA <small>(last 24h)</small></h1>";

const keywords = (list: string) =>
  parseTalk(
    "NVDA",
    `${HEADING}<p>Mentions <b>5</b></p><p>Nearby keywords: ${list}</p>`,
  ).keywords;

describe("parseTalk", () => {
  test("reads the figures and keywords, ignoring scripts and styles", () => {
    expect(parseTalk("NVDA", PAGE)).toEqual({
      symbol: "NVDA",
      mentions: 1234,
      upvotes: 5678,
      users: 900,
      positive: 66,
      wsbPositive: 71,
      keywords: [
        { word: "chips", count: 12 },
        { word: "calls", count: 9 },
      ],
    });
  });

  test("is null and empty when the page shows no figures", () => {
    expect(
      parseTalk("ZZZZ", "<html><body><p>Nothing found</p></body></html>"),
    ).toEqual({
      symbol: "ZZZZ",
      mentions: null,
      upvotes: null,
      users: null,
      positive: null,
      wsbPositive: null,
      keywords: [],
    });
  });

  test("does not take the WSB figure for a missing overall one", () => {
    const talk = parseTalk(
      "NVDA",
      `${HEADING}<p>Sentiment on WSB <b>71%</b></p>`,
    );
    expect(talk.positive).toBeNull();
    expect(talk.wsbPositive).toBe(71);
  });

  test("does not take the overall figure for a missing WSB one", () => {
    const talk = parseTalk(
      "NVDA",
      `${HEADING}<p>Overall Sentiment <b>66%</b></p>`,
    );
    expect(talk.positive).toBe(66);
    expect(talk.wsbPositive).toBeNull();
  });

  test("keeps the other figures when one is missing", () => {
    const talk = parseTalk(
      "NVDA",
      `${HEADING}<p>Mentions <b>12</b></p><p>mentioning users <b>7</b></p>`,
    );
    expect(talk).toMatchObject({ mentions: 12, upvotes: null, users: 7 });
  });

  test("reads zero as a figure", () => {
    const talk = parseTalk(
      "NVDA",
      `${HEADING}<p>Mentions <b>0</b></p><p>Upvotes <b>0</b></p><p>Overall Sentiment <b>0%</b></p>`,
    );
    expect(talk).toMatchObject({ mentions: 0, upvotes: 0, positive: 0 });
  });

  test("keeps page order, not count order", () => {
    expect(keywords("puts x3 earnings x20 guidance x5")).toEqual([
      { word: "puts", count: 3 },
      { word: "earnings", count: 20 },
      { word: "guidance", count: 5 },
    ]);
  });

  test("keeps words of three letters and drops shorter ones", () => {
    expect(keywords("gpu x6 ai x5 q x4")).toEqual([{ word: "gpu", count: 6 }]);
  });

  test.each(["the", "and", "THE"])("drops the filler word %s", (word) => {
    expect(keywords(`${word} x40 chips x12`)).toEqual([
      { word: "chips", count: 12 },
    ]);
  });

  test.each(["fuck", "Fucking", "shit", "bullshit", "bitch", "asshole"])(
    "drops the swear word %s",
    (word) => {
      expect(keywords(`${word} x40 chips x12`)).toEqual([
        { word: "chips", count: 12 },
      ]);
    },
  );
});
