import type { SportsMatch, SportsStream } from "@repo/schemas/stream/sports";

import { knownSport, sportRank } from "./catalog";
import { teamsInTitle } from "./names";

export interface Channel {
  id: string;
  name: string;
  sport: string | null;
  logo: string | null;
  streams: SportsStream[];
}

/** The provider's own section for stations, however it words it. */
const CHANNEL_SECTION = /24\s*[/x-]?\s*7|\bchannels?\b|\bnetworks?\b|\btv\b/i;

const SUFFIX = String.raw`(?:\s+(?:hd|fhd|uhd|4k|usa?|uk|\d{1,2}|24\/7|live|stream))*`;
/** "NFL Network", "NBA TV", "Golf Channel HD", "NFL RedZone". */
const STATION = new RegExp(
  String.raw`(?:\b(?:network|channel|tv|red ?zone)|24\/7)${SUFFIX}$`,
  "i",
);
/** Stations whose name is a brand: "ESPN2", "Sky Sports Main Event". */
const BRAND = new RegExp(
  String.raw`^(?:espn(?:\s?(?:\d|u|news|deportes))?|(?:sky sports?|tnt sports|bein sports?|fox sports|cbs sports|nbc sports|fs|eurosport|dazn|eleven sports|viaplay|premier sports|sport tv|supersport|tsn|sportsnet|movistar)(?:\s?\+)?(?:\s?[\p{L}\d+]+){0,3})${SUFFIX}$`,
  "iu",
);

/** Something always on, rather than a match with a start and two sides. */
export function isChannel(match: SportsMatch): boolean {
  if (match.home || match.away) return false;
  const title = match.title.trim();
  if (teamsInTitle(title, { dash: true })) return false;
  return (
    CHANNEL_SECTION.test(match.sport) ||
    CHANNEL_SECTION.test(match.sport_name) ||
    STATION.test(title) ||
    BRAND.test(title)
  );
}

/** Every other character by its code, so no two names share an address. */
function slug(name: string): string {
  return name
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(
      /[^a-z\d-]/gu,
      (character) => `_${character.codePointAt(0)?.toString(16)}_`,
    );
}

/**
 * The stations among the provider's matches. The provider may list one again
 * for each day or feed, so the id is the name's: a link keeps working, and
 * the feeds of one station are one channel with several streams.
 */
export function channelsIn(matches: readonly SportsMatch[]): Channel[] {
  const channels = new Map<string, Channel>();
  for (const match of matches) {
    if (match.finished || !isChannel(match)) continue;
    const name = match.title.trim();
    const id = `channel-${slug(name)}`;
    const channel = channels.get(id);
    if (channel) {
      channel.logo ??= match.poster;
      channel.streams.push(...match.streams);
      continue;
    }
    channels.set(id, {
      id,
      name,
      sport:
        knownSport(name) ??
        knownSport(match.sport) ??
        knownSport(match.sport_name),
      logo: match.poster,
      streams: [...match.streams],
    });
  }
  const rank = ({ sport }: Channel) => sportRank(sport ?? "");
  return [...channels.values()].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
  );
}
