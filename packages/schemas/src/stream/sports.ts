import { z } from "zod";

/** The sports provider's schedule, as it answers it. */

const timestamp = z.iso.datetime({ offset: true });

const teamSchema = z.object({
  name: z.string(),
  badge: z.url().nullable(),
});

const streamSchema = z.object({
  id: z.union([z.number().int(), z.string()]),
  stream_id: z.number().int().nullish(),
  no: z.number().int(),
  language: z.string(),
  hd: z.boolean(),
  origin: z.string(),
  custom: z.boolean(),
  provider: z.string(),
  name: z.string().nullable(),
  real_url: z.string().nullish(),
  embed_url: z.string().nullish().catch(undefined),
});
export type SportsStream = z.infer<typeof streamSchema>;

export const matchSchema = z.object({
  id: z.number().int(),
  api_id: z.string(),
  title: z.string(),
  sport: z.string(),
  sport_name: z.string(),
  starts_at: timestamp,
  timestamp: z.number().int(),
  live: z.boolean(),
  finished: z.boolean(),
  popular: z.boolean(),
  pinned: z.boolean(),
  poster: z.string().nullable(),
  home: teamSchema.nullable(),
  away: teamSchema.nullable(),
  stream_count: z.number().int().nonnegative(),
  sources: z.object({
    gs: z.number().int().nullable(),
    sc: z.number().int().nullable(),
    se: z.number().int().nullable(),
  }),
  api: z.string(),
  streams: z.array(streamSchema),
});
export type SportsMatch = z.infer<typeof matchSchema>;

export const scheduleSchema = z.object({
  generated_at: timestamp,
  date: z.string().nullable(),
  count: z.number().int().nonnegative(),
  sports: z.record(z.string(), z.number().int().nonnegative()),
  matches: z.array(matchSchema),
});
export type Schedule = z.infer<typeof scheduleSchema>;

/** What Stream's own clients read: `GET /sports` and `GET /sports/:id`. */

export const eventStateSchema = z.enum(["upcoming", "live", "finished"]);
export type EventState = z.infer<typeof eventStateSchema>;

const eventTeamSchema = z.object({
  name: z.string(),
  badge: z.string().nullable(),
  score: z.number().nullable(),
});
export type EventTeam = z.infer<typeof eventTeamSchema>;

const scoreValueSchema = z.object({
  label: z.string(),
  home: z.number(),
  away: z.number(),
});
const skaterSchema = z.object({
  name: z.string(),
  goals: z.number(),
  assists: z.number(),
  points: z.number(),
  shots: z.number(),
});
const scorecardSchema = z.object({
  source: z.enum(["NHL", "OpenLigaDB"]),
  status: z.string().nullable(),
  periods: z.array(scoreValueSchema),
  statistics: z.array(scoreValueSchema),
  skaters: z
    .object({ home: z.array(skaterSchema), away: z.array(skaterSchema) })
    .optional(),
});
export type SportsScorecard = z.infer<typeof scorecardSchema>;

const labelledSchema = z.object({ id: z.string(), label: z.string() });

export const sportsEventSchema = z.object({
  id: z.string(),
  sport: z.string(),
  sportLabel: z.string(),
  competition: z.string().nullable(),
  title: z.string(),
  startsAt: z.iso.datetime(),
  /** The day and time at home, so every screen in the house agrees. */
  day: z.string(),
  time: z.string(),
  state: eventStateSchema,
  /** The provider carries it, whether or not it has started. */
  onStream: z.boolean(),
  venue: z.string().nullable(),
  poster: z.string().nullable(),
  home: eventTeamSchema.nullable(),
  away: eventTeamSchema.nullable(),
  scorecard: scorecardSchema.optional(),
});
export type SportsEvent = z.infer<typeof sportsEventSchema>;

/** A station that is always on, like NFL Network, rather than a match. */
export const sportsChannelSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Null for a station that isn't about one sport. */
  sport: z.string().nullable(),
  logo: z.string().nullable(),
});
export type SportsChannel = z.infer<typeof sportsChannelSchema>;

export const sportsListingSchema = z.object({
  /** The first is today. */
  days: z.array(labelledSchema),
  yesterday: labelledSchema.optional(),
  /** Every sport in the listing, in the order to show them. */
  sports: z.array(labelledSchema),
  /** Ordered by sport, competition, then what is still to come first. */
  events: z.array(sportsEventSchema),
  channels: z.array(sportsChannelSchema),
  /** The city the times are for. */
  place: z.string(),
});
export type SportsListing = z.infer<typeof sportsListingSchema>;

export const LIVE_EMBED_MIME_TYPE = "text/html";

export const liveSourceSchema = z.object({
  id: z.string(),
  url: z.url(),
  mimeType: z.string(),
  label: z.string(),
});
export type LiveSource = z.infer<typeof liveSourceSchema>;

export const sportsWatchSchema = z.object({
  title: z.string(),
  subtitle: z.string(),
  poster: z.string().nullable(),
  /** Null for a channel. */
  event: sportsEventSchema.nullable(),
  dayLabel: z.string().nullable(),
  /** Best first; empty while there is nothing to play. */
  streams: z.array(liveSourceSchema),
});
export type SportsWatch = z.infer<typeof sportsWatchSchema>;

export interface SportsSection {
  sport: string;
  label: string;
  groups: { competition: string | null; events: SportsEvent[] }[];
}

/** One day's events by sport, then competition, in the listing's order. */
export function sportsSections(
  listing: Pick<SportsListing, "sports" | "events">,
  day: string,
  sport: string | null = null,
): SportsSection[] {
  return listing.sports.flatMap(({ id, label }) => {
    if (sport !== null && sport !== id) return [];
    const groups: SportsSection["groups"] = [];
    for (const event of listing.events) {
      if (event.sport !== id || event.day !== day) continue;
      const group = groups.find(
        ({ competition }) => competition === event.competition,
      );
      if (group) group.events.push(event);
      else groups.push({ competition: event.competition, events: [event] });
    }
    return groups.length > 0 ? [{ sport: id, label, groups }] : [];
  });
}

/** What is on now, whatever its day; what Stream can play comes first. */
export function liveEvents(
  listing: Pick<SportsListing, "events">,
  sport: string | null = null,
): SportsEvent[] {
  const live = listing.events.filter(
    (event) =>
      event.state === "live" && (sport === null || event.sport === sport),
  );
  return [
    ...live.filter((event) => event.onStream),
    ...live.filter((event) => !event.onStream),
  ];
}

export function sportsChannels(
  listing: Pick<SportsListing, "channels">,
  sport: string | null = null,
): SportsChannel[] {
  return sport === null
    ? listing.channels
    : listing.channels.filter((channel) => channel.sport === sport);
}

/** What to say in place of a picture when there is nothing to play. */
export function sportsNotice({ event }: Pick<SportsWatch, "event">): string {
  if (!event) {
    return "This channel has no stream right now. Keep this open and it will start as soon as there is one.";
  }
  if (event.state === "finished") return "This one has ended.";
  if (event.state === "live") {
    return "There’s no stream for this one right now. Keep this open and it will start as soon as there is one.";
  }
  return event.onStream
    ? "Keep this open and it will start as soon as the stream does."
    : "We don’t have a stream for this one yet. They often appear shortly before the start.";
}
