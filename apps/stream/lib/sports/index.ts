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
import { liveSources, playableStreams } from "./streams";

const DAY = 24 * 60 * 60_000;
const SCHEDULE_DAYS = 7;

interface Schedule {
  now: number;
  timeZone: string;
  events: SportsEvent[];
  channels: Channel[];
}

/** From yesterday, so a match past midnight is still on, to the last day shown. */
async function readSchedule(): Promise<Schedule> {
  const now = Date.now();
  const from = now - DAY;
  const to = now + (SCHEDULE_DAYS + 1) * DAY;
  const [fixtures, matches] = await Promise.all([
    fixturesBetween(from, to),
    providerMatches(),
  ]);
  const inWindow = matches.filter((match) => {
    if (isChannel(match)) return false;
    const at = Date.parse(match.starts_at);
    return match.live || (at >= from && at < to);
  });
  return {
    now,
    timeZone: sportsTimeZone(),
    events: mergeSchedules(fixtures, inWindow),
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
  };
}

export async function sportsListing(): Promise<SportsListing> {
  const schedule = await readSchedule();
  const { now, timeZone, channels } = schedule;
  const days = dayKeys(now, SCHEDULE_DAYS, timeZone);
  const events = schedule.events
    .map((event) => ({ rank: event.rank, event: listed(event, schedule) }))
    .filter(({ event }) => event.state === "live" || days.includes(event.day))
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
    days: days.map((id) => ({ id, label: dayLabel(id, days[0] ?? id) })),
    sports: [
      ...new Map(events.map((event) => [event.sport, event.sportLabel])),
    ].map(([id, label]) => ({ id, label })),
    events,
    channels: channels.map(({ streams: _, ...channel }) => channel),
    place: timeZone.split("/").at(-1)?.replaceAll("_", " ") ?? timeZone,
  };
}

/** One event or channel with its links, which are read fresh every time. */
export async function sportsWatch(id: string): Promise<SportsWatch | null> {
  const schedule = await readSchedule();
  const channel = schedule.channels.find((item) => item.id === id);
  if (channel) {
    return {
      title: channel.name,
      subtitle: "Always on",
      poster: channel.logo,
      event: null,
      dayLabel: null,
      streams: liveSources(channel.streams),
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
  return {
    title: event.title,
    subtitle: event.competition ?? event.sportLabel,
    poster: event.poster,
    event,
    dayLabel: dayLabel(event.day, dayKey(schedule.now, schedule.timeZone)),
    streams: playableStreams(found.match),
  };
}
