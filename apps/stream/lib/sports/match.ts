import type {
  EventState,
  EventTeam,
  SportsMatch,
  SportsScorecard,
} from "@repo/schemas/stream/sports";

import { providerSport, sportMinutes, sportRank } from "./catalog";
import { teamKey, teamScore, teamsInTitle, titleWords } from "./names";

export interface SportsFixture {
  id: string;
  sport: string;
  sportLabel: string;
  competition: string;
  /** Where the competition comes in its sport. */
  rank: number;
  women: boolean;
  title: string;
  /** Epoch milliseconds. */
  startsAt: number;
  venue: string | null;
  home: string | null;
  away: string | null;
  homeScore: number | null;
  awayScore: number | null;
}

export interface SportsEvent {
  id: string;
  sport: string;
  sportLabel: string;
  competition: string | null;
  rank: number;
  title: string;
  startsAt: number;
  venue: string | null;
  poster: string | null;
  home: EventTeam | null;
  away: EventTeam | null;
  match: SportsMatch | null;
  women?: boolean;
  scoreState?: EventState;
  scorecard?: SportsScorecard;
  nhlGame?: { id: number; reversed: boolean };
}

const MINUTE = 60_000;
/** Schedules disagree on kick-offs, and some list the broadcast's start. */
const TEAM_TOLERANCE = 3 * 60 * MINUTE;
const RACE_TOLERANCE = 90 * MINUTE;

const OTHER_SERIES =
  /moto ?gp|moto ?[23e]\b|\bf(?:ormula)?[ -]?(?:[234]|e)\b|nascar|indy ?car|\bwec\b|rally|superbike/i;
const FORMULA_ONE = /\bf1\b|formula[ -]?(?:1|one)\b/i;

export function providerEventId(match: SportsMatch): string {
  return `match-${match.id}`;
}

function raceScore(fixture: SportsFixture, match: SportsMatch): number {
  if (OTHER_SERIES.test(match.title)) return 0;
  const words = titleWords(match.title);
  const place = [...titleWords(fixture.title.split(":")[0] ?? "")].filter(
    (word) => word !== "grand" && word !== "prix",
  );
  if (place.length > 0 && place.every((word) => words.has(word))) return 4;
  return FORMULA_ONE.test(match.title) ? 2 : 0;
}

function matchTeams(
  match: SportsMatch,
  options?: { dash: boolean },
): [string, string] | null {
  if (match.home && match.away) return [match.home.name, match.away.name];
  const teams = teamsInTitle(match.title, options);
  return teams && /\s(?:at|@)\s/i.test(match.title)
    ? [teams[1], teams[0]]
    : teams;
}

interface Pairing {
  fixture: SportsFixture;
  match: SportsMatch;
  score: number;
  apart: number;
  swapped: boolean;
}

function pair(fixture: SportsFixture, match: SportsMatch): Pairing | null {
  if (providerSport(match.sport, match.sport_name).sport !== fixture.sport) {
    return null;
  }
  const apart = Math.abs(Date.parse(match.starts_at) - fixture.startsAt);
  if (!fixture.home || !fixture.away) {
    const score = apart <= RACE_TOLERANCE ? raceScore(fixture, match) : 0;
    return score ? { fixture, match, score, apart, swapped: false } : null;
  }
  if (apart > TEAM_TOLERANCE) return null;
  const teams = matchTeams(match, { dash: true });
  if (!teams) return null;
  const [first, second] = teams.map((name) => teamKey(name, fixture.sport));
  const home = teamKey(fixture.home, fixture.sport);
  const away = teamKey(fixture.away, fixture.sport);
  if (!first || !second) return null;
  const women = first.women || second.women || /\bwomen/i.test(match.title);
  if (women !== (fixture.women || home.women || away.women)) return null;

  const both = (a: number, b: number) => (a && b ? a + b : 0);
  const straight = both(teamScore(home, first), teamScore(away, second));
  const crossed = both(teamScore(home, second), teamScore(away, first));
  const score = Math.max(straight, crossed);
  if (score === 0) return null;
  return { fixture, match, score, apart, swapped: crossed > straight };
}

function fromFixture(
  fixture: SportsFixture,
  pairing: Pairing | null,
): SportsEvent {
  const match = pairing?.match ?? null;
  const [home, away] = pairing?.swapped
    ? [match?.away, match?.home]
    : [match?.home, match?.away];
  return {
    id: fixture.id,
    sport: fixture.sport,
    sportLabel: fixture.sportLabel,
    competition: fixture.competition,
    rank: fixture.rank,
    women: fixture.women,
    title: fixture.title,
    startsAt: fixture.startsAt,
    venue: fixture.venue,
    poster: match?.poster ?? null,
    home: fixture.home
      ? {
          name: fixture.home,
          badge: home?.badge ?? null,
          score: fixture.homeScore,
        }
      : null,
    away: fixture.away
      ? {
          name: fixture.away,
          badge: away?.badge ?? null,
          score: fixture.awayScore,
        }
      : null,
    match,
  };
}

function fromMatch(match: SportsMatch): SportsEvent {
  const { sport, label } = providerSport(match.sport, match.sport_name);
  const teams = matchTeams(match);
  return {
    id: providerEventId(match),
    sport,
    sportLabel: label,
    competition: null,
    rank: Number.MAX_SAFE_INTEGER,
    title: match.title,
    startsAt: Date.parse(match.starts_at),
    venue: null,
    poster: match.poster,
    home: teams
      ? { name: teams[0], badge: match.home?.badge ?? null, score: null }
      : null,
    away: teams
      ? { name: teams[1], badge: match.away?.badge ?? null, score: null }
      : null,
    match,
  };
}

/**
 * One list out of the public schedule and the provider's. A match is given
 * to at most one fixture, the best-named and then the closest in time, so a
 * double-header keeps its two games apart. A match no fixture claims is still
 * an event: the provider covers sports the public schedule doesn't.
 */
export function mergeSchedules(
  fixtures: readonly SportsFixture[],
  matches: readonly SportsMatch[],
): SportsEvent[] {
  const pairings = fixtures
    .flatMap((fixture) =>
      matches.flatMap((match) => pair(fixture, match) ?? []),
    )
    .sort((a, b) => b.score - a.score || a.apart - b.apart);
  const byFixture = new Map<string, Pairing>();
  const taken = new Set<number>();
  for (const pairing of pairings) {
    if (byFixture.has(pairing.fixture.id) || taken.has(pairing.match.id)) {
      continue;
    }
    byFixture.set(pairing.fixture.id, pairing);
    taken.add(pairing.match.id);
  }
  return [
    ...fixtures.map((fixture) =>
      fromFixture(fixture, byFixture.get(fixture.id) ?? null),
    ),
    ...matches.filter((match) => !taken.has(match.id)).map(fromMatch),
  ].sort(
    (a, b) =>
      a.startsAt - b.startsAt ||
      sportRank(a.sport) - sportRank(b.sport) ||
      a.rank - b.rank ||
      a.title.localeCompare(b.title),
  );
}

/** The provider knows; without it, a final score or the clock decides. */
export function eventState(event: SportsEvent, now: number): EventState {
  if (event.scoreState) return event.scoreState;
  if (event.match?.finished) return "finished";
  if (event.match?.live) return "live";
  if (event.home?.score != null && event.away?.score != null) return "finished";
  if (now < event.startsAt) return "upcoming";
  return now < event.startsAt + sportMinutes(event.sport) * MINUTE
    ? "live"
    : "finished";
}
