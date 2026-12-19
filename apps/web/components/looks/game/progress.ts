export const PLACES = [
  "cabin",
  "workshop",
  "library",
  "post-office",
  "clock-tower",
  "notice-board",
  "terminal",
  "trail",
  "lake",
] as const;

export type PlaceId = (typeof PLACES)[number];

export const FLAGS = [
  "moved",
  "snowball-hit",
  "skated",
  "fox-petted",
  "resume-read",
  "letter-sent",
] as const;

export type FlagId = (typeof FLAGS)[number];

export type GameEvent =
  | { kind: "place"; place: PlaceId }
  | { kind: "present"; projectId: string }
  | { kind: "signpost"; id: string }
  | { kind: "page"; path: string }
  | { kind: "flag"; flag: FlagId }
  | { kind: "totals"; presents: number; signposts: number };

export interface Progress {
  xp: number;
  places: PlaceId[];
  presents: string[];
  signposts: string[];
  pages: string[];
  flags: FlagId[];
  achievements: AchievementId[];
  totals: { presents: number; signposts: number };
}

export const EMPTY_PROGRESS: Progress = {
  xp: 0,
  places: [],
  presents: [],
  signposts: [],
  pages: [],
  flags: [],
  achievements: [],
  totals: { presents: 0, signposts: 0 },
};

export const EVENT_XP = {
  place: 25,
  present: 40,
  signpost: 15,
  page: 30,
  flag: 20,
} as const;

interface AchievementDef {
  title: string;
  description: string;
  xp: number;
  test: (progress: Progress) => boolean;
}

const has = <T>(list: readonly T[], item: T) => list.includes(item);
const completes = (found: number, total: number) => total > 0 && found >= total;

const BASE_ACHIEVEMENTS = {
  "first-steps": {
    title: "First steps",
    description: "Take a walk through the snow",
    xp: 10,
    test: (p) => has(p.flags, "moved"),
  },
  "home-for-the-holidays": {
    title: "Home for the holidays",
    description: "Knock on the cabin door",
    xp: 50,
    test: (p) => has(p.places, "cabin"),
  },
  tinkerer: {
    title: "Tinkerer",
    description: "Unwrap your first present",
    xp: 50,
    test: (p) => p.presents.length > 0,
  },
  "santas-helper": {
    title: "Santa's helper",
    description: "Unwrap every present in the village",
    xp: 150,
    test: (p) => completes(p.presents.length, p.totals.presents),
  },
  bookworm: {
    title: "Bookworm",
    description: "Browse the library shelves",
    xp: 50,
    test: (p) => has(p.places, "library"),
  },
  trailblazer: {
    title: "Trailblazer",
    description: "Read every signpost on the Trail of Years",
    xp: 120,
    test: (p) => completes(p.signposts.length, p.totals.signposts),
  },
  "pen-pal": {
    title: "Pen pal",
    description: "Post a letter to Deniz",
    xp: 100,
    test: (p) => has(p.flags, "letter-sent"),
  },
  "ice-dancer": {
    title: "Ice dancer",
    description: "Skate across the frozen lake",
    xp: 40,
    test: (p) => has(p.flags, "skated"),
  },
  sharpshooter: {
    title: "Sharpshooter",
    description: "Hit a snowman with a snowball",
    xp: 40,
    test: (p) => has(p.flags, "snowball-hit"),
  },
  "fox-friend": {
    title: "Fox friend",
    description: "Pet the sleepy fox",
    xp: 30,
    test: (p) => has(p.flags, "fox-petted"),
  },
  scholar: {
    title: "Scholar",
    description: "Unroll the résumé scroll",
    xp: 40,
    test: (p) => has(p.flags, "resume-read"),
  },
  explorer: {
    title: "Explorer",
    description: "Visit every landmark in Lopes Hollow",
    xp: 120,
    test: (p) => PLACES.every((place) => has(p.places, place)),
  },
  "deep-diver": {
    title: "Deep diver",
    description: "Open three project or post pages",
    xp: 80,
    test: (p) => p.pages.length >= 3,
  },
} satisfies Record<string, AchievementDef>;

type BaseAchievementId = keyof typeof BASE_ACHIEVEMENTS;
export type AchievementId = BaseAchievementId | "merry-christmas";

const BASE_IDS = Object.keys(BASE_ACHIEVEMENTS) as BaseAchievementId[];

export const ACHIEVEMENTS: Record<AchievementId, AchievementDef> = {
  ...BASE_ACHIEVEMENTS,
  "merry-christmas": {
    title: "Merry Christmas",
    description: "Unlock every other achievement and light the star",
    xp: 250,
    test: (p) => BASE_IDS.every((id) => has(p.achievements, id)),
  },
};

export const ACHIEVEMENT_IDS = Object.keys(ACHIEVEMENTS) as AchievementId[];

/** Level n starts at 50·(n−1)² XP. */
export function levelFor(xp: number): {
  level: number;
  floor: number;
  next: number;
} {
  const level = Math.floor(Math.sqrt(Math.max(0, xp) / 50)) + 1;
  return { level, floor: 50 * (level - 1) ** 2, next: 50 * level ** 2 };
}

function addUnique<T>(list: readonly T[], item: T): T[] | null {
  return list.includes(item) ? null : [...list, item];
}

function record(progress: Progress, event: GameEvent): Progress | null {
  switch (event.kind) {
    case "place": {
      const places = addUnique(progress.places, event.place);
      return places
        ? { ...progress, places, xp: progress.xp + EVENT_XP.place }
        : null;
    }
    case "present": {
      const presents = addUnique(progress.presents, event.projectId);
      return presents
        ? { ...progress, presents, xp: progress.xp + EVENT_XP.present }
        : null;
    }
    case "signpost": {
      const signposts = addUnique(progress.signposts, event.id);
      return signposts
        ? { ...progress, signposts, xp: progress.xp + EVENT_XP.signpost }
        : null;
    }
    case "page": {
      const pages = addUnique(progress.pages, event.path);
      return pages
        ? { ...progress, pages, xp: progress.xp + EVENT_XP.page }
        : null;
    }
    case "flag": {
      const flags = addUnique(progress.flags, event.flag);
      return flags
        ? { ...progress, flags, xp: progress.xp + EVENT_XP.flag }
        : null;
    }
    case "totals": {
      const { presents, signposts } = event;
      if (
        presents === progress.totals.presents &&
        signposts === progress.totals.signposts
      ) {
        return null;
      }
      return { ...progress, totals: { presents, signposts } };
    }
  }
}

export interface EventResult {
  progress: Progress;
  xpGained: number;
  unlocked: AchievementId[];
}

/** Idempotent: an event already recorded yields the same progress and no XP. */
export function applyEvent(progress: Progress, event: GameEvent): EventResult {
  const recorded = record(progress, event);
  if (!recorded) return { progress, xpGained: 0, unlocked: [] };

  let next = recorded;
  const unlocked: AchievementId[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ACHIEVEMENT_IDS) {
      if (next.achievements.includes(id) || !ACHIEVEMENTS[id].test(next)) {
        continue;
      }
      next = {
        ...next,
        achievements: [...next.achievements, id],
        xp: next.xp + ACHIEVEMENTS[id].xp,
      };
      unlocked.push(id);
      changed = true;
    }
  }
  return { progress: next, xpGained: next.xp - progress.xp, unlocked };
}

const stringsIn = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

/** Accepts anything read back from storage; drops unknown places, flags and achievements. */
export function parseProgress(raw: unknown): Progress {
  if (typeof raw !== "object" || raw === null) return EMPTY_PROGRESS;
  const value = raw as Record<string, unknown>;
  const list = (key: string) => {
    const item = value[key];
    return [...new Set(stringsIn(item))];
  };
  const totals =
    typeof value.totals === "object" && value.totals !== null
      ? (value.totals as Record<string, unknown>)
      : {};
  const count = (item: unknown) =>
    typeof item === "number" && Number.isFinite(item) && item >= 0
      ? Math.floor(item)
      : 0;
  return {
    xp: count(value.xp),
    places: list("places").filter((item): item is PlaceId =>
      (PLACES as readonly string[]).includes(item),
    ),
    presents: list("presents"),
    signposts: list("signposts"),
    pages: list("pages"),
    flags: list("flags").filter((item): item is FlagId =>
      (FLAGS as readonly string[]).includes(item),
    ),
    achievements: list("achievements").filter((item): item is AchievementId =>
      (ACHIEVEMENT_IDS as readonly string[]).includes(item),
    ),
    totals: {
      presents: count(totals.presents),
      signposts: count(totals.signposts),
    },
  };
}
