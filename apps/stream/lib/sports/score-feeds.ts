import "server-only";

import type { SportsScorecard } from "@repo/schemas/stream/sports";
import { z } from "zod";

import { seasonYears } from "./catalog";
import { dayKeys } from "./days";
import type { ScoreGame } from "./scoreboard";

const NHL = "https://api-web.nhle.com/v1/score";
const OPEN_LIGA = "https://api.openligadb.de/getmatchdata";
const DAY = 86_400_000;

const localized = z.object({ default: z.string() });
const periodType = z.object({
  number: z.number().int().positive(),
  periodType: z.string(),
});
const hockeyTeam = z.object({
  name: localized,
  abbrev: z.string(),
  logo: z.string().optional(),
  score: z.number().optional(),
  sog: z.number().optional(),
});
const hockeyGame = z.object({
  id: z.number().int().positive(),
  startTimeUTC: z.iso.datetime({ offset: true }),
  venue: localized.optional(),
  homeTeam: hockeyTeam,
  awayTeam: hockeyTeam,
  gameState: z.string(),
  gameScheduleState: z.string().optional(),
  periodDescriptor: periodType.optional(),
  clock: z
    .object({ timeRemaining: z.string(), inIntermission: z.boolean() })
    .optional(),
  gameOutcome: z.object({ lastPeriodType: z.string() }).optional(),
  goals: z
    .array(z.object({ teamAbbrev: z.string(), period: z.number().int() }))
    .optional(),
});

const soccerTeam = z.object({
  teamName: z.string(),
  teamIconUrl: z.string().nullish(),
});
const soccerGame = z.object({
  matchDateTimeUTC: z.iso.datetime({ offset: true }),
  matchIsFinished: z.boolean(),
  team1: soccerTeam,
  team2: soccerTeam,
  matchResults: z
    .array(
      z.object({
        resultTypeID: z.number(),
        pointsTeam1: z.number().nonnegative(),
        pointsTeam2: z.number().nonnegative(),
      }),
    )
    .nullish(),
});

function badgeUrl(value?: string | null): string | null {
  if (!value) return null;
  if (
    value.length < 24_000 &&
    /^data:image\/(?:png|jpeg);base64,[a-z0-9+/=]+$/i.test(value)
  )
    return value;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol === "http:") url.protocol = "https:";
  return url.protocol === "https:" ? url.href : null;
}

function readHockey(input: unknown): ScoreGame[] {
  return z
    .object({ games: z.array(z.unknown()) })
    .parse(input)
    .games.flatMap((row) => {
      const result = hockeyGame.safeParse(row);
      if (
        !result.success ||
        (result.data.gameScheduleState &&
          result.data.gameScheduleState !== "OK")
      )
        return [];
      const game = result.data;
      const {
        homeTeam,
        awayTeam,
        periodDescriptor,
        clock,
        goals,
        gameOutcome,
      } = game;
      const state = ["OFF", "FINAL"].includes(game.gameState)
        ? "finished"
        : ["LIVE", "CRIT"].includes(game.gameState)
          ? "live"
          : ["FUT", "PRE"].includes(game.gameState)
            ? "upcoming"
            : null;
      const period = periodDescriptor?.number ?? 0;
      const lastPeriod =
        gameOutcome?.lastPeriodType ?? periodDescriptor?.periodType;
      const status =
        state === "finished" && lastPeriod && lastPeriod !== "REG"
          ? `Final / ${lastPeriod}`
          : state === "live" && period
            ? clock?.inIntermission
              ? `Intermission · P${period}`
              : [
                  period > 3 ? (lastPeriod ?? "OT") : `P${period}`,
                  clock?.timeRemaining,
                ]
                  .filter(Boolean)
                  .join(" · ")
            : null;
      const periods =
        goals && period > 0
          ? Array.from(
              {
                length: Math.min(lastPeriod === "SO" ? period - 1 : period, 12),
              },
              (_, index) => {
                const number = index + 1;
                const count = (team: string) =>
                  goals.filter(
                    (goal) =>
                      goal.period === number && goal.teamAbbrev === team,
                  ).length;
                return {
                  label:
                    number <= 3
                      ? `P${number}`
                      : number === 4
                        ? "OT"
                        : `OT ${number - 3}`,
                  home: count(homeTeam.abbrev),
                  away: count(awayTeam.abbrev),
                };
              },
            )
          : [];
      const team = (side: typeof homeTeam) => ({
        name: side.name.default,
        badge: badgeUrl(side.logo),
        score:
          state === "live" || state === "finished"
            ? (side.score ?? null)
            : null,
      });
      return [
        {
          sport: "ice-hockey",
          nhlId: game.id,
          competition: "NHL",
          startsAt: Date.parse(game.startTimeUTC),
          venue: game.venue?.default ?? null,
          state,
          home: team(homeTeam),
          away: team(awayTeam),
          card: {
            source: "NHL",
            status,
            periods,
            statistics:
              homeTeam.sog != null && awayTeam.sog != null
                ? [
                    {
                      label: "Shots on goal",
                      home: homeTeam.sog,
                      away: awayTeam.sog,
                    },
                  ]
                : [],
          },
        },
      ];
    });
}

function readSoccer(input: unknown, competition: string): ScoreGame[] {
  return z
    .array(z.unknown())
    .parse(input)
    .flatMap((row) => {
      const result = soccerGame.safeParse(row);
      if (!result.success) return [];
      const game = result.data;
      const half = game.matchResults?.find((score) => score.resultTypeID === 1);
      const final = game.matchIsFinished
        ? game.matchResults?.find((score) => score.resultTypeID === 2)
        : undefined;
      const last = final ?? half;
      return [
        {
          sport: "football",
          competition,
          startsAt: Date.parse(game.matchDateTimeUTC),
          venue: null,
          state: game.matchIsFinished ? "finished" : half ? "live" : null,
          home: {
            name: game.team1.teamName,
            badge: badgeUrl(game.team1.teamIconUrl),
            score: last?.pointsTeam1 ?? null,
          },
          away: {
            name: game.team2.teamName,
            badge: badgeUrl(game.team2.teamIconUrl),
            score: last?.pointsTeam2 ?? null,
          },
          card: {
            source: "OpenLigaDB",
            status: null,
            periods: [
              ...(half
                ? [
                    {
                      label: "HT",
                      home: half.pointsTeam1,
                      away: half.pointsTeam2,
                    },
                  ]
                : []),
              ...(final
                ? [
                    {
                      label: "FT",
                      home: final.pointsTeam1,
                      away: final.pointsTeam2,
                    },
                  ]
                : []),
            ],
            statistics: [],
          },
        },
      ];
    });
}

type Cached = { games: ScoreGame[]; until: number };
const feeds = new Map<string, Cached>();
const pending = new Map<string, Promise<ScoreGame[]>>();

function scoreFeed(
  url: string,
  ttl: number,
  parse: (body: unknown) => ScoreGame[],
) {
  const cached = feeds.get(url);
  if (cached && cached.until > Date.now()) return Promise.resolve(cached.games);
  const running = pending.get(url);
  if (running) return running;
  const request = fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(4_000),
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const games = parse(await response.json());
      feeds.set(url, { games, until: Date.now() + ttl });
      return games;
    })
    .catch(() => {
      const games = cached?.games ?? [];
      feeds.set(url, { games, until: Date.now() + 30_000 });
      return games;
    })
    .finally(() => pending.delete(url));
  pending.set(url, request);
  return request;
}

export async function scoresBetween(
  from: number,
  to: number,
  now: number,
): Promise<ScoreGame[]> {
  // NHL dates are North American calendar dates, and a late game starts the next UTC day.
  const dates = dayKeys(
    from,
    Math.ceil((to - from) / DAY) + 2,
    "America/New_York",
  );
  const activeDates = dayKeys(now - DAY, 2, "America/New_York");
  const competitions = [
    { feed: "bl1", name: "Bundesliga" },
    { feed: "pl", name: "Premier League" },
    { feed: "ucl", name: "Champions League" },
  ];
  const games = await Promise.all([
    ...dates.map((date) =>
      scoreFeed(
        `${NHL}/${date}`,
        activeDates.includes(date) ? 30_000 : 15 * 60_000,
        readHockey,
      ),
    ),
    ...competitions.flatMap(({ feed, name }) =>
      seasonYears("split", from, to).map((year) =>
        scoreFeed(`${OPEN_LIGA}/${feed}/${year}`, 5 * 60_000, (body) =>
          readSoccer(body, name),
        ),
      ),
    ),
  ]);
  return games
    .flat()
    .filter(({ startsAt }) => startsAt >= from && startsAt < to);
}

const skater = z.object({
  name: localized,
  goals: z.number(),
  assists: z.number(),
  points: z.number(),
  sog: z.number(),
});
const skaters = z.object({
  forwards: z.array(skater),
  defense: z.array(skater),
});
const nhlBoxScore = z.object({
  playerByGameStats: z.object({ homeTeam: skaters, awayTeam: skaters }),
});

export async function nhlSkaters(
  id: number,
  reversed: boolean,
): Promise<SportsScorecard["skaters"]> {
  try {
    const response = await fetch(
      `https://api-web.nhle.com/v1/gamecenter/${id}/boxscore`,
      {
        next: { revalidate: 30 },
        signal: AbortSignal.timeout(3_000),
      },
    );
    if (!response.ok) return undefined;
    const {
      playerByGameStats: { homeTeam, awayTeam },
    } = nhlBoxScore.parse(await response.json());
    const rows = ({ forwards, defense }: z.infer<typeof skaters>) =>
      [...forwards, ...defense]
        .sort(
          (a, b) =>
            b.points - a.points ||
            b.goals - a.goals ||
            b.sog - a.sog ||
            a.name.default.localeCompare(b.name.default),
        )
        .map(({ name, goals, assists, points, sog }) => ({
          name: name.default,
          goals,
          assists,
          points,
          shots: sog,
        }));
    return {
      home: rows(reversed ? awayTeam : homeTeam),
      away: rows(reversed ? homeTeam : awayTeam),
    };
  } catch {
    return undefined;
  }
}
