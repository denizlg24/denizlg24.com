import { describe, expect, test } from "bun:test";
import {
  LIVE_EMBED_MIME_TYPE,
  liveSourceSchema,
  type SportsMatch,
  type SportsStream,
  scheduleSchema,
} from "@repo/schemas/stream/sports";

import { liveSources, playableStreams } from "@/lib/sports/streams";

const HLS = "application/vnd.apple.mpegurl";

function stream(over: Partial<SportsStream> = {}): SportsStream {
  return {
    id: 1,
    no: 1,
    language: "en",
    hd: false,
    origin: "gs",
    custom: false,
    provider: "gs",
    name: null,
    real_url: "https://cdn.example.com/live/index.m3u8",
    ...over,
  };
}

function matchWith(
  streams: SportsStream[],
  over: Partial<SportsMatch> = {},
): SportsMatch {
  return {
    id: 10,
    api_id: "10",
    title: "Arsenal vs Chelsea",
    sport: "football",
    sport_name: "Football",
    starts_at: "2026-12-26T15:00:00Z",
    timestamp: Date.parse("2026-12-26T15:00:00Z") / 1000,
    live: true,
    finished: false,
    popular: false,
    pinned: false,
    poster: null,
    home: { name: "Arsenal", badge: null },
    away: { name: "Chelsea", badge: null },
    stream_count: streams.length,
    sources: { gs: null, sc: null, se: null },
    api: "gs",
    streams,
    ...over,
  };
}

const labelOf = (over: Partial<SportsStream>) =>
  playableStreams(matchWith([stream(over)])).map((source) => source.label);

describe("playableStreams", () => {
  test("nothing plays without a match or without streams", () => {
    expect(playableStreams(null)).toEqual([]);
    expect(playableStreams(matchWith([]))).toEqual([]);
  });

  test("nothing plays once the match is finished", () => {
    expect(
      playableStreams(matchWith([stream()], { live: false, finished: true })),
    ).toEqual([]);
    expect(
      playableStreams(matchWith([stream()], { live: true, finished: true })),
    ).toEqual([]);
  });

  test("a match that is not live yet still lists its streams", () => {
    expect(
      playableStreams(matchWith([stream()], { live: false })),
    ).toHaveLength(1);
  });

  test("keeps http and https URLs as they are", () => {
    const urls = [
      "https://cdn.example.com/a.m3u8",
      "http://cdn.example.com/b.m3u8",
    ];
    const sources = playableStreams(
      matchWith(
        urls.map((real_url, index) =>
          stream({ id: index, no: index + 1, real_url }),
        ),
      ),
    );
    expect(sources.map((source) => source.url)).toEqual(urls);
  });

  test.each([
    null,
    "",
    "not a url",
    "/live/index.m3u8",
    "javascript:alert(1)",
    "ftp://cdn.example.com/index.m3u8",
    "data:text/html,hello",
  ])("drops a stream whose URL is %p and keeps the rest", (real_url) => {
    const good = stream({ id: 2, no: 2 });
    const sources = playableStreams(
      matchWith([stream({ id: 1, no: 1, real_url }), good]),
    );
    expect(sources.map((source) => source.url)).toEqual([
      "https://cdn.example.com/live/index.m3u8",
    ]);
  });

  test("puts HD before SD, then goes by number", () => {
    const entry = (no: number, hd: boolean) =>
      stream({ id: no, no, hd, real_url: `https://cdn.example.com/${no}` });
    const sources = playableStreams(
      matchWith([
        entry(10, false),
        entry(3, true),
        entry(1, false),
        entry(12, true),
        entry(2, false),
      ]),
    );
    expect(sources.map((source) => source.url)).toEqual([
      "https://cdn.example.com/3",
      "https://cdn.example.com/12",
      "https://cdn.example.com/1",
      "https://cdn.example.com/2",
      "https://cdn.example.com/10",
    ]);
  });

  test("leaves the match's own stream order untouched", () => {
    const match = matchWith([
      stream({ id: 1, no: 2 }),
      stream({ id: 2, no: 1, hd: true }),
    ]);
    const before = structuredClone(match);
    playableStreams(match);
    expect(match).toEqual(before);
  });

  test("ids differ when only the provider, the id or the number differs", () => {
    const sources = playableStreams(
      matchWith([
        stream({ provider: "gs", id: 1, no: 1 }),
        stream({ provider: "sc", id: 1, no: 1 }),
        stream({ provider: "gs", id: 2, no: 1 }),
        stream({ provider: "gs", id: 1, no: 2 }),
      ]),
    );
    expect(sources).toHaveLength(4);
    expect(new Set(sources.map((source) => source.id)).size).toBe(4);
  });

  test.each([
    ["https://cdn.example.com/index.m3u8", HLS],
    ["https://cdn.example.com/index.m3u8?token=abc.def&e=1", HLS],
    ["https://cdn.example.com/live/42", HLS],
    ["https://cdn.example.com/live/42?file=clip.mp4", HLS],
    ["https://cdn.example.com/clip.mp4", "video/mp4"],
    ["https://cdn.example.com/clip.mp4?token=abc", "video/mp4"],
  ])("%p plays as %p", (real_url, mimeType) => {
    const sources = playableStreams(matchWith([stream({ real_url })]));
    expect(sources.map((source) => source.mimeType)).toEqual([mimeType]);
  });

  test("keeps the provider's embed URL through schedule parsing", () => {
    const embed_url = "https://player.example.com/watch/54923";
    const { matches } = scheduleSchema.parse({
      generated_at: "2026-12-26T14:00:00Z",
      date: null,
      count: 1,
      sports: {},
      matches: [
        matchWith([
          stream({
            real_url: "https://gooz.aapmains.net/new-stream-embed/54923",
            stream_id: null,
            embed_url,
          }),
          stream({ id: 2, no: 2, real_url: undefined, embed_url }),
        ]),
      ],
    });
    expect(playableStreams(matches[0])).toMatchObject([
      { url: embed_url, mimeType: LIVE_EMBED_MIME_TYPE },
      { url: embed_url, mimeType: LIVE_EMBED_MIME_TYPE },
    ]);
  });

  test("the relay uses real_url and keeps the browser player’s source ID", () => {
    const real_url = "https://gooz.aapmains.net/new-stream-embed/54923";
    const embed_url = "https://player.example.com/watch/54923";
    const rows = [
      stream({ real_url, embed_url }),
      stream({ id: 2, no: 2, real_url: undefined, embed_url }),
    ];
    const [regular] = liveSources(rows);
    expect(regular.url).toBe(embed_url);
    expect(liveSources(rows, "relay")).toEqual([{ ...regular, url: real_url }]);
  });

  test("a player page with no alternate URL is still an embed", () => {
    const real_url = "https://gooz.aapmains.net/new-stream-embed/54923";
    expect(
      liveSources([stream({ real_url, embed_url: "javascript:alert(1)" })]),
    ).toMatchObject([{ url: real_url, mimeType: LIVE_EMBED_MIME_TYPE }]);
  });

  test("keeps direct HLS when an embed page also exists", () => {
    expect(
      liveSources([
        stream({ embed_url: "https://player.example.com/watch/1" }),
      ]),
    ).toMatchObject([
      { url: "https://cdn.example.com/live/index.m3u8", mimeType: HLS },
    ]);
  });

  test("the label carries the stream's name, or its number without one", () => {
    expect(labelOf({ name: "Sky Sports", no: 4 })).toEqual([
      expect.stringContaining("Sky Sports"),
    ]);
    expect(labelOf({ name: null, no: 4 })).toEqual([
      expect.stringContaining("Stream 4"),
    ]);
  });

  test.each([
    ["en", "English"],
    ["pt", "Portuguese"],
    ["es", "Spanish"],
  ])("the label spells out the language code %p", (language, spelled) => {
    expect(labelOf({ language })).toEqual([expect.stringContaining(spelled)]);
  });

  test("a language that is not a code does not break the list", () => {
    expect(labelOf({ language: "English" })).toEqual([
      expect.stringContaining("English"),
    ]);
    expect(labelOf({ language: "" })).toHaveLength(1);
  });

  test("only an HD stream says HD", () => {
    expect(labelOf({ hd: true })).toEqual([expect.stringContaining("HD")]);
    expect(labelOf({ hd: false })).toEqual([expect.not.stringContaining("HD")]);
  });
});

describe("liveSources", () => {
  const link = (name: string) => `https://cdn.example.com/${name}.m3u8`;
  const urlsOf = (streams: readonly SportsStream[]) =>
    liveSources(streams).map(({ url }) => url);

  test("no streams give no sources", () => {
    expect(liveSources([])).toEqual([]);
  });

  test("every source is a playable id, URL, type and label", () => {
    const sources = liveSources([stream(), stream({ id: "b", no: 2 })]);
    expect(sources).toHaveLength(2);
    expect(sources.map((source) => liveSourceSchema.parse(source))).toEqual(
      sources,
    );
  });

  test("only http and https links are offered", () => {
    expect(
      urlsOf([
        stream({ id: 1, no: 1, real_url: null }),
        stream({ id: 2, no: 2, real_url: "rtmp://cdn.example.com/live" }),
        stream({ id: 3, no: 3, real_url: "javascript:alert(1)" }),
        stream({ id: 4, no: 4, real_url: "http://cdn.example.com/a.m3u8" }),
        stream({ id: 5, no: 5, real_url: link("b") }),
      ]),
    ).toEqual(["http://cdn.example.com/a.m3u8", link("b")]);
  });

  test("HD comes first, then the stream number", () => {
    expect(
      urlsOf([
        stream({ id: 1, no: 10, real_url: link("sd-10") }),
        stream({ id: 2, no: 11, hd: true, real_url: link("hd-11") }),
        stream({ id: 3, no: 2, real_url: link("sd-2") }),
        stream({ id: 4, no: 9, hd: true, real_url: link("hd-9") }),
      ]),
    ).toEqual([link("hd-9"), link("hd-11"), link("sd-2"), link("sd-10")]);
  });

  test("a stream offered twice appears once", () => {
    expect(
      urlsOf([
        stream({ real_url: link("a") }),
        stream({ id: 2, no: 2, real_url: link("b") }),
        stream({ real_url: link("a") }),
      ]),
    ).toEqual([link("a"), link("b")]);
  });

  test("two feeds both numbered from 1 are all offered under unique ids", () => {
    const feed = (name: string) =>
      [1, 2].map((no) =>
        stream({ id: no, no, real_url: link(`${name}-${no}`) }),
      );
    const sources = liveSources([...feed("a"), ...feed("b"), ...feed("a")]);
    expect(sources.map(({ url }) => url).toSorted()).toEqual(
      ["a-1", "a-2", "b-1", "b-2"].map(link),
    );
    expect(new Set(sources.map(({ id }) => id)).size).toBe(4);
  });

  test("leaves its input untouched", () => {
    const streams = [
      stream({ id: 1, no: 2 }),
      stream({ id: 2, no: 1, hd: true }),
      stream({ id: 1, no: 2 }),
    ];
    const before = structuredClone(streams);
    liveSources(streams);
    expect(streams).toEqual(before);
  });
});
