import "server-only";

import { z } from "zod";

import { COMPETITIONS, type Competition, SPORTS, seasonYears } from "./catalog";
import type { SportsFixture } from "./match";

/**
 * The public schedule: fixturedownload.com's season feeds (free for personal
 * use, with credit) and Jolpica for Formula 1. A season is one small file, so
 * it is kept in memory and refreshed behind the reader's back.
 */

const MINUTE = 60_000;
const FRESH = 60 * MINUTE;
const RETRY = 5 * MINUTE;
const MISSING = 12 * 60 * MINUTE;
const CONCURRENCY = 6;
/** Jolpica refuses callers that don't name their app and its version. */
const USER_AGENT = "stream-schedule/1.0";

const feedSchema = z.array(
  z.object({
    MatchNumber: z.number().int(),
    DateUtc: z.string(),
    Location: z.string().nullable(),
    HomeTeam: z.string().nullable(),
    AwayTeam: z.string().nullable(),
    HomeTeamScore: z.number().nullable(),
    AwayTeamScore: z.number().nullable(),
  }),
);

const sessionSchema = z
  .object({ date: z.string(), time: z.string().optional() })
  .optional();
const formulaOneSchema = z.object({
  MRData: z.object({
    RaceTable: z.object({
      Races: z.array(
        z.object({
          round: z.string(),
          raceName: z.string(),
          Circuit: z.object({ circuitName: z.string() }),
          date: z.string(),
          time: z.string().optional(),
          Qualifying: sessionSchema,
          Sprint: sessionSchema,
          SprintQualifying: sessionSchema,
        }),
      ),
    }),
  }),
});

const UNDECIDED = /^(tb[acd]|to be (announced|confirmed|decided|determined))$/i;

function readSeason(
  competition: Competition,
  rank: number,
  season: string,
  body: unknown,
): SportsFixture[] {
  return feedSchema.parse(body).flatMap((row) => {
    const startsAt = Date.parse(row.DateUtc.replace(" ", "T"));
    const home = row.HomeTeam?.trim();
    const away = row.AwayTeam?.trim();
    if (Number.isNaN(startsAt) || !home || !away) return [];
    if (UNDECIDED.test(home) || UNDECIDED.test(away)) return [];
    return {
      id: `${season}-${row.MatchNumber}`,
      sport: competition.sport,
      sportLabel: SPORTS[competition.sport].label,
      competition: competition.name,
      rank,
      women: competition.women ?? false,
      title: `${home} v ${away}`,
      startsAt,
      venue: row.Location?.trim() || null,
      home,
      away,
      homeScore: row.HomeTeamScore,
      awayScore: row.AwayTeamScore,
    };
  });
}

function readFormulaOne(year: number, body: unknown): SportsFixture[] {
  return formulaOneSchema.parse(body).MRData.RaceTable.Races.flatMap((race) =>
    [
      { name: "Race", session: race },
      { name: "Qualifying", session: race.Qualifying },
      { name: "Sprint", session: race.Sprint },
      { name: "Sprint qualifying", session: race.SprintQualifying },
    ].flatMap(({ name, session }) => {
      if (!session?.time) return [];
      return {
        id: `f1-${year}-${race.round}-${name.toLowerCase().replace(" ", "-")}`,
        sport: "motorsport",
        sportLabel: SPORTS.motorsport.label,
        competition: "Formula 1",
        rank: 0,
        women: false,
        title: `${race.raceName}: ${name}`,
        startsAt: Date.parse(`${session.date}T${session.time}`),
        venue: race.Circuit.circuitName,
        home: null,
        away: null,
        homeScore: null,
        awayScore: null,
      };
    }),
  );
}

interface Feed {
  key: string;
  url: string;
  read: (body: unknown) => SportsFixture[];
}

function feedsFor(from: number, to: number): Feed[] {
  return [
    ...COMPETITIONS.flatMap((competition, rank) =>
      seasonYears(competition.season, from, to).map((year) => {
        const key = `${competition.feed}-${year}`;
        return {
          key,
          url: `https://fixturedownload.com/feed/json/${key}`,
          read: (body: unknown) => readSeason(competition, rank, key, body),
        };
      }),
    ),
    ...seasonYears("calendar", from, to).map((year) => ({
      key: `f1-${year}`,
      url: `https://api.jolpi.ca/ergast/f1/${year}.json`,
      read: (body: unknown) => readFormulaOne(year, body),
    })),
  ];
}

interface Entry {
  fixtures: SportsFixture[];
  staleAt: number;
}

const seasons = new Map<string, Entry>();
const loading = new Map<string, Promise<void>>();

async function load(feed: Feed): Promise<void> {
  const previous = seasons.get(feed.key)?.fixtures ?? [];
  try {
    const response = await fetch(feed.url, {
      cache: "no-store",
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 404) {
      seasons.set(feed.key, { fixtures: [], staleAt: Date.now() + MISSING });
      return;
    }
    if (!response.ok) throw new Error(`answered ${response.status}`);
    seasons.set(feed.key, {
      fixtures: feed.read(await response.json()),
      staleAt: Date.now() + FRESH,
    });
  } catch (error) {
    console.error(`[stream] sports feed ${feed.key} failed`, error);
    seasons.set(feed.key, { fixtures: previous, staleAt: Date.now() + RETRY });
  }
}

function loadOnce(feed: Feed): Promise<void> {
  const running = loading.get(feed.key);
  if (running) return running;
  const started = load(feed).finally(() => loading.delete(feed.key));
  loading.set(feed.key, started);
  return started;
}

async function loadAll(feeds: readonly Feed[]): Promise<void> {
  const queue = [...feeds];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let feed = queue.shift(); feed; feed = queue.shift()) {
        await loadOnce(feed);
      }
    }),
  );
}

/** Every fixture starting in the window. Only a season never read is waited for. */
export async function fixturesBetween(
  from: number,
  to: number,
): Promise<SportsFixture[]> {
  const feeds = feedsFor(from, to);
  const now = Date.now();
  await loadAll(feeds.filter((feed) => !seasons.has(feed.key)));
  void loadAll(
    feeds.filter((feed) => (seasons.get(feed.key)?.staleAt ?? 0) <= now),
  );
  return feeds.flatMap((feed) =>
    (seasons.get(feed.key)?.fixtures ?? []).filter(
      ({ startsAt }) => startsAt >= from && startsAt < to,
    ),
  );
}
