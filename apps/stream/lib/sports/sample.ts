import "server-only";

import type { Schedule, SportsMatch } from "@repo/schemas/stream/sports";

import { fixturesBetween } from "./fixtures";

/**
 * Stands in for the provider under `next dev` with `STREAM_SPORTS_SAMPLE=1`:
 * the public fixtures around now in the provider's shape, some of them moved
 * to be on air, plus matches only the provider has. The streams are public
 * HLS test streams: one live, one recorded, one that fails.
 */

const HOUR = 60 * 60_000;
const TEST_STREAMS = [
  "https://demo.unified-streaming.com/k8s/live/stable/live.isml/.m3u8",
  "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8",
  "https://stream.invalid/offline.m3u8",
];

function streams(live: boolean): SportsMatch["streams"] {
  return TEST_STREAMS.map((url, index) => ({
    id: index + 1,
    no: index + 1,
    language: index === 1 ? "pt" : "en",
    hd: index < 2,
    origin: "sample",
    custom: false,
    provider: "sample",
    name: index === 2 ? "Broken stream" : null,
    real_url: live ? url : null,
  }));
}

function sampleMatch(
  id: number,
  values: Pick<SportsMatch, "title" | "sport" | "sport_name"> & {
    startsAt: number;
    live: boolean;
    teams?: [string, string];
  },
): SportsMatch {
  const { startsAt, live, teams, ...rest } = values;
  return {
    ...rest,
    id,
    api_id: `sample-${id}`,
    starts_at: new Date(startsAt).toISOString(),
    timestamp: Math.floor(startsAt / 1000),
    live,
    finished: false,
    popular: live,
    pinned: false,
    poster: null,
    home: teams ? { name: teams[0], badge: null } : null,
    away: teams ? { name: teams[1], badge: null } : null,
    stream_count: TEST_STREAMS.length,
    sources: { gs: null, sc: null, se: null },
    api: "sample",
    streams: streams(live),
  };
}

export async function sampleSchedule(): Promise<Schedule> {
  const now = Date.now();
  const fixtures = await fixturesBetween(now - 2 * HOUR, now + 72 * HOUR);
  const matches = [
    sampleMatch(1, {
      title: "Benfica vs Sporting CP",
      sport: "football",
      sport_name: "Football",
      startsAt: now - HOUR,
      live: true,
      teams: ["Benfica", "Sporting CP"],
    }),
    sampleMatch(2, {
      title: "Sinner vs Alcaraz",
      sport: "tennis",
      sport_name: "Tennis",
      startsAt: now - HOUR / 2,
      live: true,
    }),
    sampleMatch(3, {
      title: "UFC Fight Night",
      sport: "fight",
      sport_name: "Fight (UFC, Boxing)",
      startsAt: now + 5 * HOUR,
      live: false,
    }),
    sampleMatch(4, {
      title: "World Darts Championship",
      sport: "darts",
      sport_name: "Darts",
      startsAt: now + HOUR,
      live: false,
    }),
    ...["NFL Network", "NFL RedZone", "NBA TV", "Sky Sports Main Event"].map(
      (title, index) =>
        sampleMatch(20 + index, {
          title,
          sport: "24/7 streams",
          sport_name: "24/7 Streams",
          startsAt: now - 30 * 24 * HOUR,
          live: true,
        }),
    ),
    ...fixtures.flatMap((fixture, index) =>
      fixture.home && fixture.away
        ? sampleMatch(100 + index, {
            title: `${fixture.home} vs ${fixture.away}`,
            sport: fixture.sport,
            sport_name: fixture.sportLabel,
            startsAt: fixture.startsAt,
            live: fixture.startsAt <= now,
            teams: [fixture.home, fixture.away],
          })
        : [],
    ),
  ];
  return {
    generated_at: new Date(now).toISOString(),
    date: null,
    count: matches.length,
    sports: {},
    matches,
  };
}
