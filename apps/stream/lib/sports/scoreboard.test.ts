import { describe, expect, test } from "bun:test";

import { eventState, type SportsEvent } from "@/lib/sports/match";
import { enrichSportsEvent, type ScoreGame } from "@/lib/sports/scoreboard";

const startsAt = Date.parse("2026-12-23T00:00:00Z");
const fixture: SportsEvent = {
  id: "nhl-fixture",
  sport: "ice-hockey",
  sportLabel: "Ice hockey",
  competition: "NHL",
  rank: 0,
  title: "Toronto Maple Leafs v Washington Capitals",
  startsAt,
  venue: null,
  poster: null,
  home: { name: "Toronto Maple Leafs", badge: null, score: null },
  away: { name: "Washington Capitals", badge: null, score: null },
  match: null,
};

const game: ScoreGame = {
  sport: "ice-hockey",
  competition: "NHL",
  startsAt,
  venue: "Arena",
  home: {
    name: "Capitals",
    badge: "https://example.com/capitals.svg",
    score: 3,
  },
  away: {
    name: "Maple Leafs",
    badge: "https://example.com/leafs.svg",
    score: 1,
  },
  state: "live",
  nhlId: 123,
  card: {
    source: "NHL",
    status: "P2 · 07:10",
    periods: [{ label: "P1", home: 2, away: 1 }],
    statistics: [{ label: "Shots on goal", home: 20, away: 12 }],
  },
};

describe("score coverage", () => {
  test("orients logos, live scores, periods and shots to the fixture's teams", () => {
    const event = enrichSportsEvent(fixture, [game]);
    expect(event.home).toEqual({
      name: "Toronto Maple Leafs",
      badge: game.away.badge,
      score: 1,
    });
    expect(event.away?.score).toBe(3);
    expect(event.scorecard?.periods).toEqual([
      { label: "P1", home: 1, away: 2 },
    ]);
    expect(event.scorecard?.statistics).toEqual([
      { label: "Shots on goal", home: 12, away: 20 },
    ]);
    expect(event.nhlGame).toEqual({ id: 123, reversed: true });
    expect(eventState(event, startsAt + 60 * 60_000)).toBe("live");
  });

  test("ignores another league, a late rematch and a tied candidate", () => {
    expect(
      enrichSportsEvent(fixture, [
        { ...game, competition: "AHL" },
        { ...game, startsAt: startsAt + 3 * 60 * 60_000 },
      ]).scorecard,
    ).toBeUndefined();
    expect(
      enrichSportsEvent(fixture, [game, { ...game, nhlId: 124 }]).scorecard,
    ).toBeUndefined();
  });

  test("NFL logos cover a fixture without a stream or a score", () => {
    const event = enrichSportsEvent(
      {
        ...fixture,
        sport: "american-football",
        competition: "NFL",
        home: { name: "Philadelphia Eagles", badge: null, score: null },
        away: { name: "Houston Texans", badge: null, score: null },
      },
      [],
    );
    expect(event.home?.badge).toEndWith("/PHI");
    expect(event.away?.badge).toEndWith("/HOU");
    expect(event.home?.score).toBeNull();
  });
});
