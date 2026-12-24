import { describe, expect, test } from "bun:test";
import type { SportsMatch } from "@repo/schemas/stream/sports";

import {
  eventState,
  mergeSchedules,
  providerEventId,
  type SportsEvent,
  type SportsFixture,
} from "@/lib/sports/match";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const KICKOFF = Date.parse("2026-12-26T15:00:00Z");

const badge = (name: string) =>
  `https://badges.example.com/${encodeURIComponent(name)}.png`;

function fixture(over: Partial<SportsFixture> = {}): SportsFixture {
  const home = over.home === undefined ? "Arsenal" : over.home;
  const away = over.away === undefined ? "Chelsea" : over.away;
  return {
    id: "fixture-1",
    sport: "football",
    sportLabel: "Football",
    competition: "Premier League",
    rank: 1,
    women: false,
    title: `${home} vs ${away}`,
    startsAt: KICKOFF,
    venue: null,
    homeScore: null,
    awayScore: null,
    ...over,
    home,
    away,
  };
}

interface MatchInput
  extends Partial<
    Omit<SportsMatch, "home" | "away" | "starts_at" | "timestamp">
  > {
  home?: string | null;
  away?: string | null;
  at?: number;
}

function match({
  home = "Arsenal",
  away = "Chelsea",
  at = KICKOFF,
  ...over
}: MatchInput = {}): SportsMatch {
  return {
    id: 100,
    api_id: "100",
    title: `${home} vs ${away}`,
    sport: "football",
    sport_name: "Football",
    live: false,
    finished: false,
    popular: false,
    pinned: false,
    poster: null,
    stream_count: 0,
    sources: { gs: null, sc: null, se: null },
    api: "gs",
    streams: [],
    ...over,
    starts_at: new Date(at).toISOString(),
    timestamp: Math.floor(at / 1000),
    home: home === null ? null : { name: home, badge: badge(home) },
    away: away === null ? null : { name: away, badge: badge(away) },
  };
}

function eventOf(events: SportsEvent[], id: string): SportsEvent {
  const found = events.filter((event) => event.id === id);
  const [event] = found;
  if (!event || found.length !== 1) {
    throw new Error(`expected one event ${id}, got ${found.length}`);
  }
  return event;
}

/** The provider match id each fixture was paired with. */
function pairings(
  fixtures: SportsFixture[],
  matches: SportsMatch[],
): Record<string, number | null> {
  const events = mergeSchedules(fixtures, matches);
  return Object.fromEntries(
    fixtures.map(({ id }) => [id, eventOf(events, id).match?.id ?? null]),
  );
}

const paired = (one: SportsFixture, other: SportsMatch) =>
  pairings([one], [other])[one.id] === other.id;

type Names = readonly [string, string];

function namesPair(sport: string, listed: Names, provided: Names): boolean {
  return paired(
    fixture({ sport, home: listed[0], away: listed[1] }),
    match({
      sport,
      sport_name: sport,
      home: provided[0],
      away: provided[1],
    }),
  );
}

describe("events", () => {
  test("no fixtures and no matches make no events", () => {
    expect(mergeSchedules([], [])).toEqual([]);
  });

  test("a fixture without a match is still an event", () => {
    const events = mergeSchedules(
      [fixture({ venue: "Emirates Stadium", homeScore: 2, awayScore: 0 })],
      [],
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: "fixture-1",
      sport: "football",
      competition: "Premier League",
      startsAt: KICKOFF,
      venue: "Emirates Stadium",
      match: null,
      home: { name: "Arsenal", badge: null, score: 2 },
      away: { name: "Chelsea", badge: null, score: 0 },
    });
  });

  test("a pair is one event: names and scores from the fixture, badges from the match", () => {
    const provided = match({ home: "Man Utd", away: "Newcastle" });
    const events = mergeSchedules(
      [
        fixture({
          home: "Manchester United",
          away: "Newcastle United",
          homeScore: 1,
          awayScore: 3,
        }),
      ],
      [provided],
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: "fixture-1",
      competition: "Premier League",
      match: provided,
      home: { name: "Manchester United", badge: badge("Man Utd"), score: 1 },
      away: { name: "Newcastle United", badge: badge("Newcastle"), score: 3 },
    });
  });

  test("events come in order of start time, whichever list they are from", () => {
    const events = mergeSchedules(
      [
        fixture({ id: "late", startsAt: KICKOFF + 5 * HOUR }),
        fixture({
          id: "early",
          home: "Everton",
          away: "Fulham",
          startsAt: KICKOFF - 5 * HOUR,
        }),
      ],
      [
        match({ id: 2, home: "Lens", away: "Nice", at: KICKOFF + 8 * HOUR }),
        match({ id: 1, home: "Lille", away: "Metz", at: KICKOFF }),
      ],
    );
    expect(events.map((event) => event.startsAt)).toEqual([
      KICKOFF - 5 * HOUR,
      KICKOFF,
      KICKOFF + 5 * HOUR,
      KICKOFF + 8 * HOUR,
    ]);
    expect(events.map((event) => event.match?.id ?? event.id)).toEqual([
      "early",
      1,
      "late",
      2,
    ]);
  });

  test("merging leaves both lists untouched", () => {
    const fixtures = [
      fixture({ id: "b", startsAt: KICKOFF + HOUR }),
      fixture({ id: "a", home: "Everton", away: "Fulham" }),
    ];
    const matches = [match({ id: 2, at: KICKOFF + HOUR }), match({ id: 1 })];
    const before = structuredClone({ fixtures, matches });
    mergeSchedules(fixtures, matches);
    expect({ fixtures, matches }).toEqual(before);
  });
});

describe("what a pair needs", () => {
  test("one agreeing team is not enough", () => {
    expect(paired(fixture(), match({ away: "Everton" }))).toBe(false);
    expect(paired(fixture(), match({ home: "Everton" }))).toBe(false);
    expect(paired(fixture(), match({ home: "Chelsea", away: "Fulham" }))).toBe(
      false,
    );
  });

  test("the same team on both sides of a match does not cover both teams", () => {
    expect(paired(fixture(), match({ home: "Arsenal", away: "Arsenal" }))).toBe(
      false,
    );
  });

  test("the same clubs in another sport do not pair", () => {
    const clubs = { home: "Barcelona", away: "Real Madrid" };
    expect(
      paired(
        fixture(clubs),
        match({ ...clubs, sport: "basketball", sport_name: "Basketball" }),
      ),
    ).toBe(false);
    expect(
      paired(
        fixture(clubs),
        match({
          ...clubs,
          sport: "american-football",
          sport_name: "American Football",
        }),
      ),
    ).toBe(false);
  });

  test("the provider's name for the sport does not matter", () => {
    expect(
      paired(fixture(), match({ sport: "soccer", sport_name: "Soccer" })),
    ).toBe(true);
  });

  test.each([-1, 1])(
    "starts pair up to three hours apart and no further (direction %p)",
    (direction) => {
      expect(
        paired(fixture(), match({ at: KICKOFF + direction * 3 * HOUR })),
      ).toBe(true);
      expect(
        paired(
          fixture(),
          match({ at: KICKOFF + direction * (3 * HOUR + MINUTE) }),
        ),
      ).toBe(false);
    },
  );

  test("a start written with a UTC offset is the same instant", () => {
    const provided = {
      ...match(),
      starts_at: "2026-12-26T20:00:00+05:00",
    };
    expect(paired(fixture(), provided)).toBe(true);
  });
});

describe("spellings of the same teams", () => {
  test.each<[string, Names, Names]>([
    ["accents", ["Atlético Madrid", "Cádiz"], ["Atletico Madrid", "Cadiz"]],
    ["ø", ["Bodø/Glimt", "Brøndby"], ["Bodo/Glimt", "Brondby"]],
    ["case", ["Arsenal", "Chelsea"], ["ARSENAL", "chelsea"]],
    [
      "punctuation",
      ["Bodø/Glimt", "Paris Saint-Germain"],
      ["Bodo Glimt", "Paris Saint Germain"],
    ],
    ["FC", ["FC Barcelona", "Arsenal FC"], ["Barcelona", "Arsenal"]],
    ["CF", ["Real Madrid", "Getafe"], ["Real Madrid CF", "Getafe CF"]],
    ["AC", ["AC Milan", "Torino"], ["Milan", "Torino FC"]],
    [
      "shortened names",
      ["Newcastle United", "Brighton & Hove Albion"],
      ["Newcastle", "Brighton"],
    ],
    [
      "Man Utd and Man City",
      ["Manchester United", "Manchester City"],
      ["Man Utd", "Man City"],
    ],
    [
      "Nott'm Forest",
      ["Nottingham Forest", "Arsenal"],
      ["Nott'm Forest", "Arsenal"],
    ],
    [
      "Spurs and Wolves",
      ["Tottenham Hotspur", "Wolverhampton Wanderers"],
      ["Spurs", "Wolves"],
    ],
    ["PSG", ["Paris Saint-Germain", "Marseille"], ["PSG", "Marseille"]],
    [
      "Atleti as Atlético de Madrid",
      ["Atlético de Madrid", "Sevilla"],
      ["Atleti", "Sevilla"],
    ],
    [
      "Atleti as Atlético Madrid",
      ["Atlético Madrid", "Sevilla"],
      ["Atleti", "Sevilla"],
    ],
    [
      "Bayern München",
      ["Bayern Munich", "Werder Bremen"],
      ["Bayern München", "Werder Bremen"],
    ],
    [
      "Lyon and Brest",
      ["Olympique Lyonnais", "Stade Brestois 29"],
      ["Lyon", "Brest"],
    ],
  ])("football: %s", (_, listed, provided) => {
    expect(namesPair("football", listed, provided)).toBe(true);
    expect(namesPair("football", provided, listed)).toBe(true);
  });

  test.each<[string, Names, Names]>([
    [
      "nicknames alone",
      ["Los Angeles Lakers", "Boston Celtics"],
      ["Lakers", "Celtics"],
    ],
    [
      "LA",
      ["Los Angeles Lakers", "Boston Celtics"],
      ["LA Lakers", "Boston Celtics"],
    ],
    [
      "Spurs and Wolves",
      ["San Antonio Spurs", "Minnesota Timberwolves"],
      ["Spurs", "Wolves"],
    ],
  ])("basketball: %s", (_, listed, provided) => {
    expect(namesPair("basketball", listed, provided)).toBe(true);
    expect(namesPair("basketball", provided, listed)).toBe(true);
  });
});

describe("different teams with similar names", () => {
  test.each<[string, string, string]>([
    ["football", "Manchester City", "Manchester United"],
    ["football", "Man City", "Man Utd"],
    ["football", "Manchester City", "Man Utd"],
    ["football", "Real Madrid", "Real Sociedad"],
    ["football", "Real Madrid", "Atlético Madrid"],
    ["football", "Real Madrid", "Atleti"],
    ["football", "AC Milan", "Inter Milan"],
    ["football", "Paris FC", "Paris Saint-Germain"],
    ["football", "Sheffield United", "Sheffield Wednesday"],
    ["football", "Newcastle United", "West Ham United"],
    ["football", "Olympique Lyonnais", "Olympique de Marseille"],
    ["basketball", "Los Angeles Lakers", "LA Clippers"],
    ["baseball", "New York Yankees", "New York Mets"],
  ])("%s: %s is not %s", (sport, one, other) => {
    expect(namesPair(sport, [one, "Rivals"], [other, "Rivals"])).toBe(false);
    expect(namesPair(sport, [other, "Rivals"], [one, "Rivals"])).toBe(false);
  });
});

describe("home and away the other way round", () => {
  test.each<[string, Names, Names]>([
    ["plain names", ["Arsenal", "Chelsea"], ["Chelsea", "Arsenal"]],
    [
      "Manchester derby",
      ["Manchester City", "Manchester United"],
      ["Man Utd", "Man City"],
    ],
    ["Milan derby", ["AC Milan", "Inter Milan"], ["Inter", "Milan"]],
    [
      "two Reals",
      ["Real Madrid", "Real Sociedad"],
      ["Real Sociedad", "Real Madrid"],
    ],
  ])(
    "the fixture's order wins and badges follow the team: %s",
    (_, listed, provided) => {
      const events = mergeSchedules(
        [
          fixture({
            home: listed[0],
            away: listed[1],
            homeScore: 2,
            awayScore: 1,
          }),
        ],
        [match({ home: provided[0], away: provided[1] })],
      );
      expect(events).toHaveLength(1);
      expect(events[0]?.home).toEqual({
        name: listed[0],
        badge: badge(provided[1]),
        score: 2,
      });
      expect(events[0]?.away).toEqual({
        name: listed[1],
        badge: badge(provided[0]),
        score: 1,
      });
    },
  );

  test("a derby listed in the same order keeps its badges in place", () => {
    const [event] = mergeSchedules(
      [fixture({ home: "Inter Milan", away: "AC Milan" })],
      [match({ home: "Inter", away: "Milan" })],
    );
    expect(event?.home?.badge).toBe(badge("Inter"));
    expect(event?.away?.badge).toBe(badge("Milan"));
  });
});

describe("teams read from the match's title", () => {
  test.each([
    "Arsenal vs Chelsea",
    "Arsenal v Chelsea",
    "Arsenal @ Chelsea",
    "Arsenal - Chelsea",
    "Chelsea - Arsenal",
    "Premier League: Arsenal vs Chelsea",
    "Premier League: Arsenal v Chelsea",
    "Premier League: Arsenal - Chelsea",
  ])("%p pairs when the match lists no teams", (title) => {
    const provided = match({ home: null, away: null, title });
    const events = mergeSchedules([fixture()], [provided]);
    expect(events).toHaveLength(1);
    expect(events[0]?.match).toEqual(provided);
    expect(events[0]?.home).toEqual({
      name: "Arsenal",
      badge: null,
      score: null,
    });
    expect(events[0]?.away).toEqual({
      name: "Chelsea",
      badge: null,
      score: null,
    });
  });

  test("a title naming only one of the teams does not pair", () => {
    const only = (title: string) => match({ home: null, away: null, title });
    expect(paired(fixture(), only("Arsenal vs Everton"))).toBe(false);
    expect(paired(fixture(), only("Arsenal TV"))).toBe(false);
  });
});

describe("women's, youth and reserve sides", () => {
  const womens: [string, SportsMatch][] = [
    ["Women", match({ home: "Arsenal Women", away: "Chelsea Women" })],
    ["W", match({ home: "Arsenal W", away: "Chelsea W" })],
    ["one side marked", match({ home: "Arsenal", away: "Chelsea W" })],
    ["title only", match({ title: "Women: Arsenal vs Chelsea" })],
    [
      "title only, no teams listed",
      match({
        home: null,
        away: null,
        title: "Arsenal Women vs Chelsea Women",
      }),
    ],
  ];

  test.each(womens)(
    "a women's match (%s) pairs with the women's fixture only",
    (_, provided) => {
      expect(paired(fixture({ women: true }), provided)).toBe(true);
      expect(paired(fixture({ women: false }), provided)).toBe(false);
    },
  );

  test("a men's match never pairs with a women's fixture", () => {
    expect(paired(fixture({ women: true }), match())).toBe(false);
  });

  test("a women's fixture may carry the marker in its own names", () => {
    const listed = fixture({
      women: true,
      home: "Arsenal Women",
      away: "Chelsea Women",
    });
    expect(
      paired(listed, match({ home: "Arsenal W", away: "Chelsea W" })),
    ).toBe(true);
  });

  test("men and women kicking off together each get their own match", () => {
    const fixtures = [
      fixture({ id: "men" }),
      fixture({ id: "women", women: true }),
    ];
    const matches = [
      match({ id: 2, home: "Arsenal Women", away: "Chelsea Women" }),
      match({ id: 1 }),
    ];
    expect(pairings(fixtures, matches)).toEqual({ men: 1, women: 2 });
  });

  test.each<Names>([
    ["Arsenal U21", "Chelsea U21"],
    ["Arsenal Under-21", "Chelsea Under-21"],
    ["Arsenal Under 21s", "Chelsea Under 21s"],
    ["Arsenal B", "Chelsea B"],
    ["Arsenal II", "Chelsea II"],
    ["Arsenal B", "Chelsea"],
  ])("%s v %s is not the first teams' match", (home, away) => {
    expect(paired(fixture(), match({ home, away }))).toBe(false);
    expect(paired(fixture({ home, away }), match())).toBe(false);
  });
});

describe("one match per fixture, one fixture per match", () => {
  const sport = "baseball";
  const teams = { home: "New York Yankees", away: "Boston Red Sox" };
  const game = (id: string, startsAt: number) =>
    fixture({ id, sport, ...teams, startsAt });
  const feed = (id: number, at: number) =>
    match({ id, sport, sport_name: "Baseball", ...teams, at });

  test.each([
    ["on time", 0, 0],
    ["both late", 40, 40],
    ["both early", -40, -40],
    ["drifting towards each other", 50, -50],
    ["the first nearly at the second", 80, 10],
  ])(
    "a double-header gives each game its own match: %s",
    (_, first, second) => {
      const fixtures = [
        game("g1", KICKOFF),
        game("g2", KICKOFF + 150 * MINUTE),
      ];
      const matches = [
        feed(1, KICKOFF + first * MINUTE),
        feed(2, KICKOFF + (150 + second) * MINUTE),
      ];
      const expected = { g1: 1, g2: 2 };
      expect(pairings(fixtures, matches)).toEqual(expected);
      expect(pairings(fixtures, matches.toReversed())).toEqual(expected);
      expect(pairings(fixtures.toReversed(), matches)).toEqual(expected);
      expect(pairings(fixtures.toReversed(), matches.toReversed())).toEqual(
        expected,
      );
    },
  );

  test("a single match in a double-header goes to the closer game only", () => {
    const fixtures = [game("g1", KICKOFF), game("g2", KICKOFF + 2 * HOUR)];
    expect(pairings(fixtures, [feed(9, KICKOFF + 2 * HOUR)])).toEqual({
      g1: null,
      g2: 9,
    });
    expect(pairings(fixtures, [feed(9, KICKOFF + 5 * MINUTE)])).toEqual({
      g1: 9,
      g2: null,
    });
  });

  test("a second match for the same fixture stays an event of its own", () => {
    const near = match({ id: 1, at: KICKOFF + 5 * MINUTE });
    const far = match({ id: 2, at: KICKOFF + 2 * HOUR });
    const events = mergeSchedules([fixture()], [far, near]);
    expect(events).toHaveLength(2);
    expect(eventOf(events, "fixture-1").match?.id).toBe(1);
    expect(eventOf(events, providerEventId(far)).match?.id).toBe(2);
  });
});

describe("Formula 1", () => {
  const session = (over: Partial<SportsFixture> = {}) =>
    fixture({
      sport: "motorsport",
      sportLabel: "Motorsport",
      competition: "Formula 1",
      title: "Abu Dhabi Grand Prix: Qualifying",
      home: null,
      away: null,
      ...over,
    });
  const race = (title: string, over: MatchInput = {}) =>
    match({
      sport: "motor-sports",
      sport_name: "Motor Sports",
      home: null,
      away: null,
      title,
      ...over,
    });

  test.each([
    "Formula 1: Abu Dhabi Grand Prix",
    "Formula 1 Qualifying",
    "F1 Qualifying",
    "Abu Dhabi GP - Qualifying",
    "ABU DHABI Grand Prix",
  ])("a session pairs with %p", (title) => {
    const events = mergeSchedules([session()], [race(title)]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: "fixture-1",
      home: null,
      away: null,
      match: { title },
    });
  });

  test("an accented place is the same place", () => {
    expect(
      paired(
        session({ title: "São Paulo Grand Prix: Race" }),
        race("Sao Paulo GP"),
      ),
    ).toBe(true);
  });

  test("starts pair up to 90 minutes apart and no further", () => {
    const title = "Formula 1: Abu Dhabi Grand Prix";
    for (const direction of [-1, 1]) {
      const off = (minutes: number) =>
        race(title, { at: KICKOFF + direction * minutes * MINUTE });
      expect(paired(session(), off(90))).toBe(true);
      expect(paired(session(), off(91))).toBe(false);
    }
  });

  test.each([
    "MotoGP: Abu Dhabi Grand Prix",
    "Moto2 Abu Dhabi Grand Prix: Qualifying",
    "Formula 2: Abu Dhabi",
    "F2 Abu Dhabi Qualifying",
    "Formula 3: Abu Dhabi",
    "F3 Abu Dhabi Qualifying",
    "Formula E: Abu Dhabi",
    "NASCAR Cup Series: Abu Dhabi",
    "IndyCar: Abu Dhabi Grand Prix",
  ])("another series never pairs: %p", (title) => {
    expect(paired(session(), race(title))).toBe(false);
  });

  test("a grand prix somewhere else does not pair", () => {
    expect(paired(session(), race("Qatar Grand Prix: Qualifying"))).toBe(false);
  });

  test("a match in another sport does not pair however it is titled", () => {
    expect(
      paired(
        session(),
        race("Abu Dhabi Open", { sport: "tennis", sport_name: "Tennis" }),
      ),
    ).toBe(false);
  });

  test("the sessions of one day each get their own match", () => {
    const fixtures = [
      session({ id: "practice", title: "Abu Dhabi Grand Prix: Practice 3" }),
      session({ id: "qualifying", startsAt: KICKOFF + 210 * MINUTE }),
    ];
    const matches = [
      race("Formula 1: Abu Dhabi", { id: 2, at: KICKOFF + 205 * MINUTE }),
      race("Formula 1: Abu Dhabi", { id: 1, at: KICKOFF - 5 * MINUTE }),
    ];
    expect(pairings(fixtures, matches)).toEqual({ practice: 1, qualifying: 2 });
  });
});

describe("matches no fixture claims", () => {
  test("become events of their own", () => {
    const provided = match({
      sport: "hockey",
      sport_name: "Hockey",
      home: "Boston Bruins",
      away: "Toronto Maple Leafs",
      title: "NHL: Bruins vs Maple Leafs",
    });
    const events = mergeSchedules([], [provided]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: providerEventId(provided),
      sport: "ice-hockey",
      competition: null,
      title: "NHL: Bruins vs Maple Leafs",
      startsAt: KICKOFF,
      match: provided,
      home: {
        name: "Boston Bruins",
        badge: badge("Boston Bruins"),
        score: null,
      },
      away: {
        name: "Toronto Maple Leafs",
        badge: badge("Toronto Maple Leafs"),
        score: null,
      },
    });
  });

  test("take an unknown sport's own slug and label", () => {
    const [event] = mergeSchedules(
      [],
      [match({ sport: "darts", sport_name: "Darts" })],
    );
    expect(event).toMatchObject({ sport: "darts", sportLabel: "Darts" });
  });

  test("read their teams from the title when none are listed", () => {
    const [event] = mergeSchedules(
      [],
      [match({ home: null, away: null, title: "La Liga: Betis vs Girona" })],
    );
    expect(event?.title).toBe("La Liga: Betis vs Girona");
    expect(event?.home).toEqual({ name: "Betis", badge: null, score: null });
    expect(event?.away).toEqual({ name: "Girona", badge: null, score: null });
  });

  test("have no teams when the title names none", () => {
    const [event] = mergeSchedules(
      [],
      [
        match({
          sport: "mma",
          sport_name: "MMA",
          home: null,
          away: null,
          title: "UFC 330 - Prelims",
        }),
      ],
    );
    expect(event).toMatchObject({
      sport: "fighting",
      title: "UFC 330 - Prelims",
      home: null,
      away: null,
    });
  });

  test("have an id that is stable and their own", () => {
    expect(providerEventId(match({ id: 1 }))).toBe(
      providerEventId(match({ id: 1 })),
    );
    const matches = [
      match({ id: 1, api_id: "1" }),
      match({ id: 2, api_id: "2" }),
    ];
    const ids = mergeSchedules([], matches).map((event) => event.id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("a whole day", () => {
  const fixtures = [
    fixture({ id: "city", home: "Manchester City", away: "Tottenham Hotspur" }),
    fixture({ id: "united", home: "Manchester United", away: "Arsenal" }),
    fixture({
      id: "madrid",
      home: "Real Madrid",
      away: "Atlético Madrid",
      startsAt: KICKOFF + 5 * HOUR,
    }),
    fixture({
      id: "nba",
      sport: "basketball",
      home: "San Antonio Spurs",
      away: "Minnesota Timberwolves",
      startsAt: KICKOFF + 9 * HOUR,
    }),
    fixture({ id: "unstreamed", home: "Burnley", away: "Brentford" }),
  ];
  const matches = [
    match({
      id: 4,
      sport: "basketball",
      sport_name: "Basketball",
      home: "Wolves",
      away: "Spurs",
      at: KICKOFF + 9 * HOUR,
    }),
    match({ id: 2, home: "Arsenal FC", away: "Man Utd" }),
    match({ id: 5, home: "Porto", away: "Benfica", at: KICKOFF + 6 * HOUR }),
    match({ id: 1, home: "Spurs", away: "Man City" }),
    match({
      id: 3,
      home: null,
      away: null,
      title: "LaLiga: Atleti vs Real Madrid",
      at: KICKOFF + 5 * HOUR,
    }),
  ];
  const expected = { city: 1, united: 2, madrid: 3, nba: 4, unstreamed: null };

  test("every fixture finds its match", () => {
    expect(pairings(fixtures, matches)).toEqual(expected);
  });

  test("the order of either list does not change the pairs", () => {
    expect(pairings(fixtures.toReversed(), matches)).toEqual(expected);
    expect(pairings(fixtures, matches.toReversed())).toEqual(expected);
  });

  test("every fixture and every match appears exactly once", () => {
    const events = mergeSchedules(fixtures, matches);
    expect(events).toHaveLength(6);
    expect(events.flatMap((event) => event.match?.id ?? []).toSorted()).toEqual(
      [1, 2, 3, 4, 5],
    );
    expect(new Set(events.map((event) => event.id)).size).toBe(6);
  });
});

describe("eventState", () => {
  function event(over: Partial<SportsEvent> = {}): SportsEvent {
    return {
      id: "fixture-1",
      sport: "football",
      sportLabel: "Football",
      competition: "Premier League",
      rank: 1,
      title: "Arsenal vs Chelsea",
      startsAt: KICKOFF,
      venue: null,
      poster: null,
      home: { name: "Arsenal", badge: null, score: null },
      away: { name: "Chelsea", badge: null, score: null },
      match: null,
      ...over,
    };
  }
  const scored = (home: number | null, away: number | null) => ({
    home: { name: "Arsenal", badge: null, score: home },
    away: { name: "Chelsea", badge: null, score: away },
  });

  test("goes from upcoming to live to finished by the clock", () => {
    for (const provided of [null, match()]) {
      const subject = event({ match: provided });
      expect(eventState(subject, KICKOFF - 1)).toBe("upcoming");
      expect(eventState(subject, KICKOFF)).toBe("live");
      expect(eventState(subject, KICKOFF + 90 * MINUTE)).toBe("live");
      expect(eventState(subject, KICKOFF + 4 * HOUR)).toBe("finished");
    }
  });

  test("the provider's live flag beats the clock and the scores", () => {
    const live = match({ live: true });
    expect(eventState(event({ match: live }), KICKOFF - 5 * MINUTE)).toBe(
      "live",
    );
    expect(eventState(event({ match: live }), KICKOFF + 5 * HOUR)).toBe("live");
    expect(
      eventState(event({ match: live, ...scored(1, 0) }), KICKOFF + HOUR),
    ).toBe("live");
  });

  test("the provider's finished flag beats the clock and the live flag", () => {
    const soon = KICKOFF + 10 * MINUTE;
    expect(eventState(event({ match: match({ finished: true }) }), soon)).toBe(
      "finished",
    );
    expect(
      eventState(event({ match: match({ finished: true, live: true }) }), soon),
    ).toBe("finished");
  });

  test("both scores mean the match is over, even goalless", () => {
    const now = KICKOFF + 100 * MINUTE;
    expect(eventState(event(scored(2, 1)), now)).toBe("finished");
    expect(eventState(event(scored(0, 0)), now)).toBe("finished");
    expect(eventState(event({ match: match(), ...scored(0, 0) }), now)).toBe(
      "finished",
    );
  });

  test("one score alone does not end the match", () => {
    const now = KICKOFF + 60 * MINUTE;
    expect(eventState(event(scored(1, null)), now)).toBe("live");
    expect(eventState(event(scored(null, 1)), now)).toBe("live");
  });

  test("an event without teams still follows the clock", () => {
    const race = event({ sport: "motorsport", home: null, away: null });
    expect(eventState(race, KICKOFF - HOUR)).toBe("upcoming");
    expect(eventState(race, KICKOFF + 10 * MINUTE)).toBe("live");
    expect(eventState(race, KICKOFF + 24 * HOUR)).toBe("finished");
  });
});
