/** The sports the schedule is divided into, in the order they are shown. */
export const SPORTS = {
  football: { label: "Soccer", minutes: 135 },
  basketball: { label: "Basketball", minutes: 165 },
  "american-football": { label: "American football", minutes: 210 },
  "ice-hockey": { label: "Ice hockey", minutes: 170 },
  baseball: { label: "Baseball", minutes: 200 },
  tennis: { label: "Tennis", minutes: 180 },
  motorsport: { label: "Motorsport", minutes: 135 },
  fighting: { label: "Boxing & MMA", minutes: 300 },
  rugby: { label: "Rugby", minutes: 120 },
  cricket: { label: "Cricket", minutes: 240 },
  "aussie-rules": { label: "Aussie rules", minutes: 170 },
  golf: { label: "Golf", minutes: 480 },
  handball: { label: "Handball", minutes: 110 },
  volleyball: { label: "Volleyball", minutes: 140 },
} as const;

export type SportId = keyof typeof SPORTS;

export const SPORT_IDS = Object.keys(SPORTS) as SportId[];

const DEFAULT_MINUTES = 180;

function isSportId(sport: string): sport is SportId {
  return Object.hasOwn(SPORTS, sport);
}

export function sportMinutes(sport: string): number {
  return isSportId(sport) ? SPORTS[sport].minutes : DEFAULT_MINUTES;
}

export function sportRank(sport: string): number {
  return isSportId(sport) ? SPORT_IDS.indexOf(sport) : SPORT_IDS.length;
}

/** First match wins, so the "football" codes that aren't soccer come first. */
const SPORT_PATTERNS: [RegExp, SportId][] = [
  [/american[\s_-]*football|\bnfl\b|\bncaaf\b|gridiron/i, "american-football"],
  [
    /aussie|australian[\s_-]*(rules|football)|\bafl\b|\bfooty\b/i,
    "aussie-rules",
  ],
  [/rugby|\bnrl\b/i, "rugby"],
  [/handball/i, "handball"],
  [/volley/i, "volleyball"],
  [/basket|\bw?nba\b/i, "basketball"],
  [/baseball|\bmlb\b/i, "baseball"],
  [/hockey|\bnhl\b/i, "ice-hockey"],
  [/tennis/i, "tennis"],
  [/motor|racing|formula|\bf1\b|nascar|indycar/i, "motorsport"],
  [/fight|boxing|\bmma\b|\bufc\b|wrestling|\bwwe\b/i, "fighting"],
  [/cricket/i, "cricket"],
  [/golf/i, "golf"],
  [/soccer|football|futbol/i, "football"],
];

export function knownSport(value: string): SportId | null {
  return SPORT_PATTERNS.find(([pattern]) => pattern.test(value))?.[1] ?? null;
}

/** The provider's sport as one of ours, or a section of its own. */
export function providerSport(
  sport: string,
  sportName: string,
): { sport: string; label: string } {
  const slugSport = knownSport(sport);
  const namedSport = knownSport(sportName);
  // The provider uses the same "football" slug for soccer and gridiron.
  const known = /^football$/i.test(sport.trim())
    ? (namedSport ?? slugSport)
    : (slugSport ?? namedSport);
  if (known) return { sport: known, label: SPORTS[known].label };
  const slug = sport
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return { sport: slug || "other", label: sportName.trim() || "Other sports" };
}

export interface Competition {
  /** The feed's name without its year: `epl` is read from `epl-2026`. */
  feed: string;
  name: string;
  sport: SportId;
  /** `split` seasons start in one year and end in the next. */
  season: "split" | "calendar";
  women?: true;
}

/** Feeds of fixturedownload.com, in the order a sport lists them. */
export const COMPETITIONS: Competition[] = [
  {
    feed: "champions-league",
    name: "Champions League",
    sport: "football",
    season: "split",
  },
  {
    feed: "europa-league",
    name: "Europa League",
    sport: "football",
    season: "split",
  },
  {
    feed: "conference-league",
    name: "Conference League",
    sport: "football",
    season: "split",
  },
  {
    feed: "nations-league",
    name: "Nations League",
    sport: "football",
    season: "split",
  },
  {
    feed: "primeira-liga",
    name: "Primeira Liga",
    sport: "football",
    season: "split",
  },
  { feed: "epl", name: "Premier League", sport: "football", season: "split" },
  { feed: "la-liga", name: "La Liga", sport: "football", season: "split" },
  { feed: "serie-a", name: "Serie A", sport: "football", season: "split" },
  {
    feed: "bundesliga",
    name: "Bundesliga",
    sport: "football",
    season: "split",
  },
  { feed: "ligue-1", name: "Ligue 1", sport: "football", season: "split" },
  { feed: "super-lig", name: "Süper Lig", sport: "football", season: "split" },
  {
    feed: "eredivisie",
    name: "Eredivisie",
    sport: "football",
    season: "split",
  },
  {
    feed: "championship",
    name: "Championship",
    sport: "football",
    season: "split",
  },
  {
    feed: "scottish-premiership",
    name: "Scottish Premiership",
    sport: "football",
    season: "split",
  },
  {
    feed: "wsl",
    name: "Women’s Super League",
    sport: "football",
    season: "split",
    women: true,
  },
  {
    feed: "afc-asian-cup",
    name: "Asian Cup",
    sport: "football",
    season: "calendar",
  },
  { feed: "mls", name: "MLS", sport: "football", season: "calendar" },
  { feed: "aleague-men", name: "A-League", sport: "football", season: "split" },
  {
    feed: "aleague-women",
    name: "A-League Women",
    sport: "football",
    season: "split",
    women: true,
  },
  { feed: "nba", name: "NBA", sport: "basketball", season: "split" },
  {
    feed: "wnba",
    name: "WNBA",
    sport: "basketball",
    season: "calendar",
    women: true,
  },
  { feed: "nbl", name: "NBL Australia", sport: "basketball", season: "split" },
  {
    feed: "wnbl",
    name: "WNBL Australia",
    sport: "basketball",
    season: "split",
    women: true,
  },
  { feed: "nfl", name: "NFL", sport: "american-football", season: "split" },
  { feed: "nhl", name: "NHL", sport: "ice-hockey", season: "split" },
  { feed: "mlb", name: "MLB", sport: "baseball", season: "calendar" },
  {
    feed: "6-nations",
    name: "Six Nations",
    sport: "rugby",
    season: "calendar",
  },
  {
    feed: "rugby-world-cup",
    name: "Rugby World Cup",
    sport: "rugby",
    season: "calendar",
  },
  {
    feed: "premiership-rugby",
    name: "Premiership Rugby",
    sport: "rugby",
    season: "split",
  },
  {
    feed: "super-rugby-pacific",
    name: "Super Rugby Pacific",
    sport: "rugby",
    season: "calendar",
  },
  { feed: "nrl", name: "NRL", sport: "rugby", season: "calendar" },
  { feed: "bbl", name: "Big Bash", sport: "cricket", season: "split" },
  { feed: "ipl", name: "IPL", sport: "cricket", season: "calendar" },
  { feed: "afl", name: "AFL", sport: "aussie-rules", season: "calendar" },
];

/** The years whose feeds cover a window; a new-year window can need two. */
export function seasonYears(
  season: Competition["season"],
  from: number,
  to: number,
): number[] {
  const yearOf = (at: number) => {
    const date = new Date(at);
    const year = date.getUTCFullYear();
    return season === "split" && date.getUTCMonth() < 6 ? year - 1 : year;
  };
  const first = yearOf(from);
  const last = yearOf(to);
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}
