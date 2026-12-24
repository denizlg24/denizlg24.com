import { describe, expect, test } from "bun:test";
import {
  liveEvents,
  type SportsChannel,
  type SportsEvent,
  sportsChannels,
  sportsNotice,
  sportsSections,
} from "@repo/schemas/stream/sports";

const TODAY = "2026-12-26";
const TOMORROW = "2026-12-27";

const SPORTS = [
  { id: "football", label: "Football" },
  { id: "basketball", label: "Basketball" },
  { id: "rugby", label: "Rugby" },
];

function event(id: string, over: Partial<SportsEvent> = {}): SportsEvent {
  return {
    id,
    sport: "football",
    sportLabel: "Football",
    competition: "Premier League",
    title: id,
    startsAt: "2026-12-26T15:00:00Z",
    day: TODAY,
    time: "15:00",
    state: "upcoming",
    onStream: false,
    venue: null,
    poster: null,
    home: null,
    away: null,
    ...over,
  };
}

const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);

describe("sportsSections", () => {
  const sectionsOf = (
    events: SportsEvent[],
    ...rest: [day: string, sport?: string | null]
  ) =>
    sportsSections({ sports: SPORTS, events }, ...rest).map(
      ({ sport, label, groups }) => ({
        sport,
        label,
        groups: groups.map((group) => [group.competition, ids(group.events)]),
      }),
    );

  test("no events, or none that day, gives no sections", () => {
    expect(sectionsOf([], TODAY)).toEqual([]);
    expect(sectionsOf([event("a")], TOMORROW)).toEqual([]);
  });

  test("hands back the events themselves", () => {
    const only = event("a", { venue: "Emirates Stadium" });
    expect(sportsSections({ sports: SPORTS, events: [only] }, TODAY)).toEqual([
      {
        sport: "football",
        label: "Football",
        groups: [{ competition: "Premier League", events: [only] }],
      },
    ]);
  });

  test("keeps only the day asked for", () => {
    const events = [
      event("today"),
      event("tomorrow", { day: TOMORROW }),
      event("today too"),
    ];
    expect(sectionsOf(events, TOMORROW)).toEqual([
      {
        sport: "football",
        label: "Football",
        groups: [["Premier League", ["tomorrow"]]],
      },
    ]);
  });

  test("sports follow the listing's order and the empty ones are left out", () => {
    const events = [
      event("rugby", { sport: "rugby", competition: "Top 14" }),
      event("nba", { sport: "basketball", competition: "NBA", day: TOMORROW }),
      event("football"),
    ];
    expect(sectionsOf(events, TODAY).map(({ sport }) => sport)).toEqual([
      "football",
      "rugby",
    ]);
  });

  test("competitions go by first appearance and gather their scattered events", () => {
    const events = [
      event("s1", { competition: "Serie A" }),
      event("p1"),
      event("n1", { competition: null }),
      event("s2", { competition: "Serie A" }),
      event("b1", { competition: "Bundesliga" }),
      event("n2", { competition: null }),
      event("p2"),
    ];
    expect(sectionsOf(events, TODAY)).toEqual([
      {
        sport: "football",
        label: "Football",
        groups: [
          ["Serie A", ["s1", "s2"]],
          ["Premier League", ["p1", "p2"]],
          [null, ["n1", "n2"]],
          ["Bundesliga", ["b1"]],
        ],
      },
    ]);
  });

  test("another day's events do not decide the competition order", () => {
    const events = [
      event("p0", { day: TOMORROW }),
      event("s1", { competition: "Serie A" }),
      event("p1"),
    ];
    expect(sectionsOf(events, TODAY)[0]?.groups).toEqual([
      ["Serie A", ["s1"]],
      ["Premier League", ["p1"]],
    ]);
  });

  test("two sports sharing a competition name stay apart", () => {
    const events = [
      event("f", { competition: "World Cup" }),
      event("r", { sport: "rugby", competition: "World Cup" }),
    ];
    expect(sectionsOf(events, TODAY)).toEqual([
      { sport: "football", label: "Football", groups: [["World Cup", ["f"]]] },
      { sport: "rugby", label: "Rugby", groups: [["World Cup", ["r"]]] },
    ]);
  });

  test("a sport narrows it down, and null means all of them", () => {
    const events = [
      event("f"),
      event("b", { sport: "basketball", competition: "NBA" }),
    ];
    const basketball = {
      sport: "basketball",
      label: "Basketball",
      groups: [["NBA", ["b"]]],
    };
    expect(sectionsOf(events, TODAY, "basketball")).toEqual([basketball]);
    expect(sectionsOf(events, TODAY, "rugby")).toEqual([]);
    expect(sectionsOf(events, TODAY, null)).toEqual(sectionsOf(events, TODAY));
    expect(sectionsOf(events, TODAY, null)).toHaveLength(2);
  });
});

describe("liveEvents", () => {
  const events = [
    event("off 1", { state: "live" }),
    event("upcoming", { onStream: true }),
    event("on 1", {
      state: "live",
      onStream: true,
      sport: "basketball",
      day: TOMORROW,
    }),
    event("finished", { state: "finished", onStream: true }),
    event("off 2", { state: "live", sport: "basketball" }),
    event("on 2", { state: "live", onStream: true }),
  ];

  test("only live events, the ones on a stream first, on any day", () => {
    expect(ids(liveEvents({ events }))).toEqual([
      "on 1",
      "on 2",
      "off 1",
      "off 2",
    ]);
    expect(liveEvents({ events }, null)).toEqual(liveEvents({ events }));
  });

  test("a sport narrows it down", () => {
    expect(ids(liveEvents({ events }, "basketball"))).toEqual([
      "on 1",
      "off 2",
    ]);
    expect(liveEvents({ events }, "rugby")).toEqual([]);
  });

  test("nothing live gives nothing", () => {
    expect(liveEvents({ events: [] })).toEqual([]);
    expect(liveEvents({ events: [event("upcoming")] })).toEqual([]);
  });

  test("leaves the listing's order untouched", () => {
    const before = structuredClone(events);
    liveEvents({ events });
    expect(events).toEqual(before);
  });
});

describe("sportsChannels", () => {
  const channel = (id: string, sport: string | null): SportsChannel => ({
    id,
    name: id,
    sport,
    logo: null,
  });
  const channels = [
    channel("nba-tv", "basketball"),
    channel("nfl-network", "american-football"),
    channel("nfl-redzone", "american-football"),
    channel("espn", null),
  ];

  test("every channel without a sport", () => {
    expect(sportsChannels({ channels })).toEqual(channels);
    expect(sportsChannels({ channels }, null)).toEqual(channels);
    expect(sportsChannels({ channels: [] })).toEqual([]);
  });

  test("only the sport's own channels with one", () => {
    expect(ids(sportsChannels({ channels }, "american-football"))).toEqual([
      "nfl-network",
      "nfl-redzone",
    ]);
    expect(sportsChannels({ channels }, "rugby")).toEqual([]);
  });
});

describe("sportsNotice", () => {
  const finished = event("x", { state: "finished" });
  const situations: [string, SportsEvent | null][] = [
    ["a channel", null],
    ["finished", finished],
    ["live", event("x", { state: "live" })],
    ["upcoming with a stream", event("x", { onStream: true })],
    ["upcoming without a stream", event("x")],
  ];

  test.each(situations)("%s gets a plain sentence", (_, of) => {
    const notice = sportsNotice({ event: of });
    expect(notice.trim().split(/\s+/).length).toBeGreaterThan(1);
    expect(notice).not.toMatch(/undefined|null|NaN|[<>{}]/);
  });

  test("every situation gets its own sentence", () => {
    const notices = situations.map(([, of]) => sportsNotice({ event: of }));
    expect(new Set(notices).size).toBe(situations.length);
  });

  test("a finished event never promises a start, on a stream or not", () => {
    for (const onStream of [true, false]) {
      expect(sportsNotice({ event: { ...finished, onStream } })).not.toMatch(
        /\b(will (start|begin|appear|be)|starts|begins|soon|(when|once|until) it)\b/i,
      );
    }
  });
});
