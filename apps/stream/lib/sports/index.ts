import "server-only";

import type {
  SportsEvent as ListedEvent,
  SportsListing,
  SportsWatch,
} from "@repo/schemas/stream/sports";

import { sportRank } from "./catalog";
import { type Channel, channelsIn, isChannel } from "./channels";
import { dayKey, dayKeys, dayLabel, sportsTimeZone, timeLabel } from "./days";
import { fixturesBetween } from "./fixtures";
import {
  eventState,
  mergeSchedules,
  providerEventId,
  type SportsEvent,
} from "./match";
import { providerMatches } from "./provider";
import { nhlSkaters, scoresBetween } from "./score-feeds";
import { enrichSportsEvent } from "./scoreboard";
import { type LiveSourceMode, liveSources, playableStreams } from "./streams";

const DAY = 24 * 60 * 60_000;
const SCHEDULE_DAYS = 7;

interface Schedule {
  now: number;
  timeZone: string;
  events: SportsEvent[];
  channels: Channel[];
}

/** Include the whole previous local day and games that cross midnight. */
async function readSchedule(
  mode: LiveSourceMode = "player",
): Promise<Schedule> {
  const now = Date.now();
  const from = now - 2 * DAY;
  const to = now + (SCHEDULE_DAYS + 1) * DAY;
  const [fixtures, matches, scores] = await Promise.all([
    fixturesBetween(from, to),
    providerMatches(),
    mode === "player" ? scoresBetween(from, to, now) : [],
  ]);
  const inWindow = matches.filter((match) => {
    if (isChannel(match)) return false;
    const at = Date.parse(match.starts_at);
    return match.live || (at >= from && at < to);
  });
  return {
    now,
    timeZone: sportsTimeZone(),
    events: mergeSchedules(fixtures, inWindow).map((event) =>
      enrichSportsEvent(event, scores),
    ),
    channels: channelsIn(matches),
  };
}

function listed(
  event: SportsEvent,
  { now, timeZone }: Pick<Schedule, "now" | "timeZone">,
): ListedEvent {
  return {
    id: event.id,
    sport: event.sport,
    sportLabel: event.sportLabel,
    competition: event.competition,
    title: event.title,
    startsAt: new Date(event.startsAt).toISOString(),
    day: dayKey(event.startsAt, timeZone),
    time: timeLabel(event.startsAt, timeZone),
    state: eventState(event, now),
    onStream: event.match !== null,
    venue: event.venue,
    poster: event.poster,
    home: event.home,
    away: event.away,
    scorecard: event.scorecard,
  };
}

export async function sportsListing(): Promise<SportsListing> {
  const schedule = await readSchedule();
  const { now, timeZone, channels } = schedule;
  const days = dayKeys(now, SCHEDULE_DAYS, timeZone);
  const today = days[0] ?? dayKey(now, timeZone);
  const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - DAY)
    .toISOString()
    .slice(0, 10);
  const events = schedule.events
    .map((event) => ({ rank: event.rank, event: listed(event, schedule) }))
    .filter(
      ({ event }) =>
        event.state === "live" ||
        event.day === yesterday ||
        days.includes(event.day),
    )
    .sort(
      (a, b) =>
        sportRank(a.event.sport) - sportRank(b.event.sport) ||
        a.event.sportLabel.localeCompare(b.event.sportLabel) ||
        a.rank - b.rank ||
        Number(a.event.state === "finished") -
          Number(b.event.state === "finished"),
    )
    .map(({ event }) => event);
  return {
    days: days.map((id) => ({ id, label: dayLabel(id, today) })),
    yesterday: { id: yesterday, label: "Yesterday" },
    sports: [
      ...new Map(events.map((event) => [event.sport, event.sportLabel])),
    ].map(([id, label]) => ({ id, label })),
    events,
    channels: channels.map(({ streams: _, ...channel }) => channel),
    place: timeZone.split("/").at(-1)?.replaceAll("_", " ") ?? timeZone,
  };
}

/** One event or channel with its links, which are read fresh every time. */
export async function sportsWatch(
  id: string,
  mode: LiveSourceMode = "player",
): Promise<SportsWatch | null> {
  const schedule = await readSchedule(mode);
  const channel = schedule.channels.find((item) => item.id === id);
  if (channel) {
    return {
      title: channel.name,
      subtitle: "Always on",
      poster: channel.logo,
      event: null,
      dayLabel: null,
      streams: liveSources(channel.streams, mode),
    };
  }
  // A link made before a match was paired with its fixture still opens it.
  const found =
    schedule.events.find((event) => event.id === id) ??
    schedule.events.find(
      ({ match }) => match !== null && providerEventId(match) === id,
    );
  if (!found) return null;
  const event = listed(found, schedule);
  if (found.nhlGame && event.scorecard && event.state !== "upcoming") {
    event.scorecard = {
      ...event.scorecard,
      skaters: await nhlSkaters(found.nhlGame.id, found.nhlGame.reversed),
    };
  }
  return {
    title: event.title,
    subtitle: event.competition ?? event.sportLabel,
    poster: event.poster,
    event,
    dayLabel: dayLabel(event.day, dayKey(schedule.now, schedule.timeZone)),
    streams: playableStreams(found.match, mode),
  };
}
