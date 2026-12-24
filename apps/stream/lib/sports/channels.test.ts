import { describe, expect, test } from "bun:test";
import type { SportsMatch, SportsStream } from "@repo/schemas/stream/sports";

import { channelsIn, isChannel } from "@/lib/sports/channels";

const ALWAYS_ON = "24/7 Streams";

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

function entry(title: string, over: Partial<SportsMatch> = {}): SportsMatch {
  const streams = over.streams ?? [];
  return {
    id: 10,
    api_id: "10",
    title,
    sport: "other",
    sport_name: "Other",
    starts_at: "2026-12-26T15:00:00Z",
    timestamp: Date.parse("2026-12-26T15:00:00Z") / 1000,
    live: true,
    finished: false,
    popular: false,
    pinned: false,
    poster: null,
    home: null,
    away: null,
    stream_count: streams.length,
    sources: { gs: null, sc: null, se: null },
    api: "gs",
    streams,
    ...over,
  };
}

const alwaysOn = (title: string, over: Partial<SportsMatch> = {}) =>
  entry(title, { sport: ALWAYS_ON, sport_name: ALWAYS_ON, ...over });

const namesIn = (matches: readonly SportsMatch[]) =>
  channelsIn(matches).map(({ name }) => name);

const idOf = (match: SportsMatch) => channelsIn([match]).map(({ id }) => id);

const STATIONS = [
  "NFL Network",
  "NFL RedZone",
  "NBA TV",
  "MLB Network",
  "Golf Channel HD",
  "Tennis Channel",
  "ESPN",
  "ESPN2",
  "Sky Sports Main Event",
  "TNT Sports 1",
  "beIN Sports 2",
  "Eurosport 1",
  "DAZN 1",
  "Sport TV 1",
];

describe("isChannel", () => {
  test.each(STATIONS)("%p is a channel", (title) => {
    expect(isChannel(entry(title))).toBe(true);
  });

  test.each(STATIONS)(
    "%p is a channel in any case and with spaces around it",
    (title) => {
      expect(isChannel(entry(title.toLowerCase()))).toBe(true);
      expect(isChannel(entry(title.toUpperCase()))).toBe(true);
      expect(isChannel(entry(`  ${title} `))).toBe(true);
    },
  );

  test.each([
    "24/7 streams",
    "24/7 Streams",
    "TV channels",
    "TV Channels",
    "Networks",
  ])("anything filed under %p is a channel, in either field", (section) => {
    expect(isChannel(entry("Red Bull", { sport: section }))).toBe(true);
    expect(isChannel(entry("Red Bull", { sport_name: section }))).toBe(true);
  });

  test("an unknown name outside such a section is not a channel", () => {
    expect(isChannel(entry("Red Bull"))).toBe(false);
  });

  test("an entry with a home or an away team is a match", () => {
    const team = { name: "Kansas City Chiefs", badge: null };
    for (const over of [
      { home: team },
      { away: team },
      { home: team, away: team },
    ]) {
      expect(isChannel(entry("NFL Network", over))).toBe(false);
      expect(isChannel(alwaysOn("Red Bull", over))).toBe(false);
    }
  });

  test.each(["Chiefs vs Bills", "Chiefs v Bills", "Arsenal - Chelsea"])(
    "%p is two sides, whatever section it is in",
    (title) => {
      expect(isChannel(entry(title))).toBe(false);
      expect(isChannel(alwaysOn(title))).toBe(false);
    },
  );

  test.each([
    ["Monaco Grand Prix", "motor-sports", "Motor Sports"],
    ["UFC 300", "fight", "Fight"],
    ["World Darts Championship", "darts", "Darts"],
    ["WWE Raw", "fight", "Fight"],
    ["Super Bowl LX", "american-football", "American Football"],
    ["Tour de France Stage 4", "cycling", "Cycling"],
  ])("%p is an event", (title, sport, sport_name) => {
    expect(isChannel(entry(title, { sport, sport_name }))).toBe(false);
  });

  test.each([
    "ESPN Events Invitational Final",
    "DAZN Boxing: Joshua vs Dubois",
    "UFC 300 on ESPN",
  ])("%p names a broadcaster but is an event", (title) => {
    expect(isChannel(entry(title))).toBe(false);
  });
});

describe("channelsIn", () => {
  test("nothing listed gives no channels", () => {
    expect(channelsIn([])).toEqual([]);
  });

  test("leaves out matches, events and finished entries", () => {
    expect(
      namesIn([
        entry("Arsenal vs Chelsea", {
          home: { name: "Arsenal", badge: null },
          away: { name: "Chelsea", badge: null },
        }),
        entry("Monaco Grand Prix"),
        alwaysOn("Chiefs vs Bills"),
        entry("NBA TV", { live: false, finished: true }),
        entry("NFL Network"),
      ]),
    ).toEqual(["NFL Network"]);
  });

  test("a station that is not marked live is still a channel", () => {
    expect(namesIn([entry("NFL Network", { live: false })])).toEqual([
      "NFL Network",
    ]);
  });

  test("carries the station's name, sport, logo and streams", () => {
    const streams = [stream({ no: 1 }), stream({ id: 2, no: 2, hd: true })];
    expect(
      channelsIn([
        alwaysOn("NFL Network", {
          poster: "https://cdn.example.com/nfl.png",
          streams,
        }),
      ]),
    ).toEqual([
      {
        id: expect.stringMatching(/^channel-./),
        name: "NFL Network",
        sport: "american-football",
        logo: "https://cdn.example.com/nfl.png",
        streams,
      },
    ]);
  });

  test("a station without a poster or streams has neither", () => {
    expect(channelsIn([entry("ESPN")])).toEqual([
      expect.objectContaining({ name: "ESPN", logo: null, streams: [] }),
    ]);
  });

  test("a station keeps its id under another provider id", () => {
    const first = idOf(entry("NFL Network", { id: 10, api_id: "10" }));
    expect(first).toHaveLength(1);
    expect(idOf(entry("NFL Network", { id: 99, api_id: "sc-99" }))).toEqual(
      first,
    );
    expect(idOf(entry("NFL NETWORK", { id: 7, api_id: "7" }))).toEqual(first);
  });

  test("different names get different, URL-safe ids", () => {
    const names = [
      "Sky Sports F1",
      "Sky Sports Golf",
      "ESPN",
      "ESPN+",
      "ESPN2",
      "Canal Sport",
      "Canal+ Sport",
      "A&E / Extra?",
      "Матч ТВ",
      "Россия 1",
      "日本テレビ",
    ];
    const channels = channelsIn(names.map((name) => alwaysOn(name)));
    expect(channels.map(({ name }) => name).toSorted()).toEqual(
      names.toSorted(),
    );
    expect(new Set(channels.map(({ id }) => id)).size).toBe(names.length);
    for (const { id } of channels) {
      expect(id).toMatch(/^channel-./);
      expect(encodeURIComponent(id)).toBe(id);
    }
  });

  test("names that spell a symbol out do not share an id with the symbol", () => {
    const channels = channelsIn([alwaysOn("ESPN+"), alwaysOn("ESPN Plus")]);
    expect(new Set(channels.map(({ id }) => id)).size).toBe(2);
  });

  test("a station listed several times is one channel with every stream in order", () => {
    const streams = [
      stream({ id: "a", no: 2 }),
      stream({ id: "b", no: 1, hd: true }),
      stream({ id: "c", no: 1, provider: "sc" }),
      stream({ id: "d", no: 5, provider: "se" }),
    ];
    const channels = channelsIn([
      entry("NFL Network", { id: 1, streams: streams.slice(0, 2) }),
      entry("NBA TV", { id: 2, streams: [stream({ id: "other" })] }),
      entry("nfl network", {
        id: 3,
        poster: "https://cdn.example.com/first.png",
        streams: streams.slice(2, 3),
      }),
      entry("NFL NETWORK", {
        id: 4,
        poster: "https://cdn.example.com/second.png",
        streams: streams.slice(3),
      }),
    ]);
    expect(channels).toHaveLength(2);
    const nfl = channels.find(({ sport }) => sport === "american-football");
    expect(nfl?.name.toLowerCase()).toBe("nfl network");
    expect(nfl?.streams).toEqual(streams);
    expect(nfl?.logo).toBe("https://cdn.example.com/first.png");
  });

  test("a finished listing adds nothing to the station's streams", () => {
    const kept = stream({ id: "kept" });
    expect(
      channelsIn([
        entry("ESPN", { finished: true, streams: [stream({ id: "gone" })] }),
        entry("ESPN", { streams: [kept] }),
      ]).map(({ streams }) => streams),
    ).toEqual([[kept]]);
  });

  test("leaves its input untouched", () => {
    const matches = [
      entry("Tennis Channel", { streams: [stream({ id: 1 })] }),
      entry("NFL Network", { streams: [stream({ id: 2 })] }),
      entry("nfl network", { poster: "x", streams: [stream({ id: 3 })] }),
    ];
    const before = structuredClone(matches);
    channelsIn(matches);
    expect(matches).toEqual(before);
  });

  test.each([
    ["NFL Network", "american-football"],
    ["NBA TV", "basketball"],
    ["Golf Channel HD", "golf"],
    ["Sky Sports Golf", "golf"],
    ["Tennis Channel", "tennis"],
    ["MLB Network", "baseball"],
    ["Sky Sports Main Event", null],
    ["Red Bull", null],
  ])("under 24/7 streams, the sport of %p is %p", (title, sport) => {
    expect(
      channelsIn([alwaysOn(title)]).map((channel) => channel.sport),
    ).toEqual([sport]);
  });

  test("the provider's sport counts only when the title names none", () => {
    const basketball = { sport: "basketball", sport_name: "Basketball" };
    const sportOf = (title: string) =>
      channelsIn([entry(title, basketball)]).map(({ sport }) => sport);
    expect(sportOf("ESPN")).toEqual(["basketball"]);
    expect(sportOf("NFL Network")).toEqual(["american-football"]);
  });

  test("goes by the app's sport order, then name, with no sport last", () => {
    expect(
      namesIn([
        alwaysOn("ESPN"),
        alwaysOn("Golf Channel"),
        alwaysOn("DAZN 1"),
        alwaysOn("NFL RedZone"),
        alwaysOn("beIN Sports 2"),
        alwaysOn("NFL Network"),
        alwaysOn("NBA TV"),
      ]),
    ).toEqual([
      "NBA TV",
      "NFL Network",
      "NFL RedZone",
      "Golf Channel",
      "beIN Sports 2",
      "DAZN 1",
      "ESPN",
    ]);
  });
});
