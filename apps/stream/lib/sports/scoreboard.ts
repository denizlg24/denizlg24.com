import type {
  EventState,
  EventTeam,
  SportsScorecard,
} from "@repo/schemas/stream/sports";

import type { SportsEvent } from "./match";
import { teamKey, teamScore } from "./names";

export interface ScoreGame {
  sport: string;
  competition: string;
  startsAt: number;
  venue: string | null;
  home: EventTeam;
  away: EventTeam;
  state: EventState | null;
  card: SportsScorecard;
  nhlId?: number;
}

const NFL_TEAMS = {
  "Arizona Cardinals": "ARI",
  "Atlanta Falcons": "ATL",
  "Baltimore Ravens": "BAL",
  "Buffalo Bills": "BUF",
  "Carolina Panthers": "CAR",
  "Chicago Bears": "CHI",
  "Cincinnati Bengals": "CIN",
  "Cleveland Browns": "CLE",
  "Dallas Cowboys": "DAL",
  "Denver Broncos": "DEN",
  "Detroit Lions": "DET",
  "Green Bay Packers": "GB",
  "Houston Texans": "HOU",
  "Indianapolis Colts": "IND",
  "Jacksonville Jaguars": "JAX",
  "Kansas City Chiefs": "KC",
  "Las Vegas Raiders": "LV",
  "Los Angeles Chargers": "LAC",
  "Los Angeles Rams": "LA",
  "Miami Dolphins": "MIA",
  "Minnesota Vikings": "MIN",
  "New England Patriots": "NE",
  "New Orleans Saints": "NO",
  "New York Giants": "NYG",
  "New York Jets": "NYJ",
  "Philadelphia Eagles": "PHI",
  "Pittsburgh Steelers": "PIT",
  "San Francisco 49ers": "SF",
  "Seattle Seahawks": "SEA",
  "Tampa Bay Buccaneers": "TB",
  "Tennessee Titans": "TEN",
  "Washington Commanders": "WAS",
};
const nflLogos = Object.entries(NFL_TEAMS).map(([name, code]) => ({
  key: teamKey(name, "american-football"),
  url: `https://static.www.nfl.com/t_q-best/league/api/clubs/logos/${code}`,
}));

function nflBadge(team: EventTeam, event: SportsEvent) {
  if (event.sport !== "american-football") return null;
  const key = teamKey(team.name, event.sport);
  return nflLogos.find((logo) => teamScore(logo.key, key) === 2)?.url ?? null;
}

function candidatesFor(event: SportsEvent, games: readonly ScoreGame[]) {
  if (!event.home || !event.away || event.women) return [];
  const home = teamKey(event.home.name, event.sport);
  const away = teamKey(event.away.name, event.sport);
  if (home.women || away.women) return [];

  return games
    .flatMap((game) => {
      const distance = Math.abs(event.startsAt - game.startsAt);
      if (
        game.sport !== event.sport ||
        (event.competition && event.competition !== game.competition) ||
        distance > 2 * 60 * 60_000
      )
        return [];
      const first = teamKey(game.home.name, game.sport);
      const second = teamKey(game.away.name, game.sport);
      const straight = teamScore(home, first) * teamScore(away, second);
      const reverse = teamScore(home, second) * teamScore(away, first);
      if (straight === reverse) return [];
      return [
        {
          game,
          reverse: reverse > straight,
          level: Math.max(straight, reverse),
          distance,
        },
      ];
    })
    .sort((a, b) => b.level - a.level || a.distance - b.distance);
}

export function enrichSportsEvent(
  event: SportsEvent,
  games: readonly ScoreGame[],
): SportsEvent {
  if (!event.home || !event.away) return event;
  const [best, second] = candidatesFor(event, games);
  const matched =
    best && (best.level !== second?.level || best.distance !== second.distance)
      ? best
      : null;
  const game = matched?.game;
  const reversed = matched?.reverse ?? false;
  const home = reversed ? game?.away : game?.home;
  const away = reversed ? game?.home : game?.away;
  const flip = (value: SportsScorecard["periods"][number]) =>
    reversed ? { ...value, home: value.away, away: value.home } : value;

  return {
    ...event,
    competition: event.competition ?? game?.competition ?? null,
    venue: event.venue ?? game?.venue ?? null,
    home: {
      ...event.home,
      badge: home?.badge ?? nflBadge(event.home, event) ?? event.home.badge,
      score: home?.score ?? event.home.score,
    },
    away: {
      ...event.away,
      badge: away?.badge ?? nflBadge(event.away, event) ?? event.away.badge,
      score: away?.score ?? event.away.score,
    },
    scoreState: game?.state ?? undefined,
    nhlGame: game?.nhlId ? { id: game.nhlId, reversed } : undefined,
    scorecard: game
      ? {
          ...game.card,
          periods: game.card.periods.map(flip),
          statistics: game.card.statistics.map(flip),
        }
      : undefined,
  };
}
