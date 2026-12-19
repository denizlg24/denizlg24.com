import { describe, expect, test } from "bun:test";
import {
  ACHIEVEMENT_IDS,
  ACHIEVEMENTS,
  type AchievementId,
  applyEvent,
  EMPTY_PROGRESS,
  EVENT_XP,
  FLAGS,
  type GameEvent,
  levelFor,
  PLACES,
  type Progress,
  parseProgress,
} from "./progress";

const SPEC_ACHIEVEMENT_XP: Record<AchievementId, number> = {
  "first-steps": 10,
  "home-for-the-holidays": 50,
  tinkerer: 50,
  "santas-helper": 150,
  bookworm: 50,
  trailblazer: 120,
  "pen-pal": 100,
  "ice-dancer": 40,
  sharpshooter: 40,
  "fox-friend": 30,
  scholar: 40,
  explorer: 120,
  "deep-diver": 80,
  "merry-christmas": 250,
};

function run(start: Progress, events: readonly GameEvent[]) {
  let progress = start;
  let xpGained = 0;
  const unlocked: AchievementId[] = [];
  for (const event of events) {
    const result = applyEvent(progress, event);
    progress = result.progress;
    xpGained += result.xpGained;
    unlocked.push(...result.unlocked);
  }
  return { progress, xpGained, unlocked };
}

const sorted = (list: readonly string[]): string[] => [...list].sort();

describe("constants", () => {
  test("EMPTY_PROGRESS has every list empty and every number zero", () => {
    expect(EMPTY_PROGRESS).toEqual({
      xp: 0,
      places: [],
      presents: [],
      signposts: [],
      pages: [],
      flags: [],
      achievements: [],
      totals: { presents: 0, signposts: 0 },
    });
  });

  test("EVENT_XP matches the spec", () => {
    expect({ ...EVENT_XP }).toEqual({
      place: 25,
      present: 40,
      signpost: 15,
      page: 30,
      flag: 20,
    });
  });

  test("PLACES and FLAGS list the spec ids", () => {
    expect([...PLACES]).toEqual([
      "cabin",
      "workshop",
      "library",
      "post-office",
      "clock-tower",
      "notice-board",
      "terminal",
      "trail",
      "lake",
    ]);
    expect([...FLAGS]).toEqual([
      "moved",
      "snowball-hit",
      "skated",
      "fox-petted",
      "resume-read",
      "letter-sent",
    ]);
  });

  test("there are exactly the 14 spec achievements, ids unique", () => {
    expect(ACHIEVEMENT_IDS.length).toBe(14);
    expect(new Set(ACHIEVEMENT_IDS).size).toBe(14);
    const specIds = Object.keys(SPEC_ACHIEVEMENT_XP).sort();
    expect(sorted(ACHIEVEMENT_IDS)).toEqual(specIds);
    expect(Object.keys(ACHIEVEMENTS).sort()).toEqual(specIds);
  });

  test("each achievement awards the spec xp", () => {
    for (const id of ACHIEVEMENT_IDS) {
      expect({ id, xp: ACHIEVEMENTS[id].xp }).toEqual({
        id,
        xp: SPEC_ACHIEVEMENT_XP[id],
      });
    }
  });

  test("no achievement condition holds on empty progress", () => {
    for (const id of ACHIEVEMENT_IDS) {
      expect({ id, holds: ACHIEVEMENTS[id].test(EMPTY_PROGRESS) }).toEqual({
        id,
        holds: false,
      });
    }
  });
});

describe("applyEvent records events", () => {
  test("a new place without an achievement earns only place xp", () => {
    const r = applyEvent(EMPTY_PROGRESS, { kind: "place", place: "workshop" });
    expect(r.progress.places).toEqual(["workshop"]);
    expect(r.progress.xp).toBe(25);
    expect(r.xpGained).toBe(25);
    expect(r.unlocked).toEqual([]);
  });

  test("a signpost earns signpost xp and nothing else while totals are zero", () => {
    const r = applyEvent(EMPTY_PROGRESS, { kind: "signpost", id: "s1" });
    expect(r.progress.signposts).toEqual(["s1"]);
    expect(r.xpGained).toBe(15);
    expect(r.unlocked).toEqual([]);
  });

  test("a page earns page xp", () => {
    const r = applyEvent(EMPTY_PROGRESS, { kind: "page", path: "/blog/a" });
    expect(r.progress.pages).toEqual(["/blog/a"]);
    expect(r.xpGained).toBe(30);
    expect(r.unlocked).toEqual([]);
  });

  test("new items are appended in order", () => {
    const { progress } = run(EMPTY_PROGRESS, [
      { kind: "place", place: "lake" },
      { kind: "place", place: "workshop" },
      { kind: "place", place: "trail" },
      { kind: "page", path: "/b" },
      { kind: "page", path: "/a" },
    ]);
    expect(progress.places).toEqual(["lake", "workshop", "trail"]);
    expect(progress.pages).toEqual(["/b", "/a"]);
  });

  test("a totals event sets totals and earns no xp", () => {
    const r = applyEvent(EMPTY_PROGRESS, {
      kind: "totals",
      presents: 5,
      signposts: 7,
    });
    expect(r.progress.totals).toEqual({ presents: 5, signposts: 7 });
    expect(r.progress.xp).toBe(0);
    expect(r.xpGained).toBe(0);
    expect(r.unlocked).toEqual([]);
  });

  test("the first present unlocks tinkerer", () => {
    const r = applyEvent(EMPTY_PROGRESS, { kind: "present", projectId: "p1" });
    expect(r.progress.presents).toEqual(["p1"]);
    expect(r.unlocked).toEqual(["tinkerer"]);
    expect(r.progress.achievements).toEqual(["tinkerer"]);
    expect(r.xpGained).toBe(40 + 50);
    expect(r.progress.xp).toBe(90);
  });

  test("a second present does not unlock tinkerer again", () => {
    const first = applyEvent(EMPTY_PROGRESS, {
      kind: "present",
      projectId: "p1",
    });
    const second = applyEvent(first.progress, {
      kind: "present",
      projectId: "p2",
    });
    expect(second.unlocked).toEqual([]);
    expect(second.xpGained).toBe(40);
    expect(second.progress.achievements).toEqual(["tinkerer"]);
    expect(second.progress.xp).toBe(130);
  });

  test("visiting the cabin unlocks home-for-the-holidays", () => {
    const r = applyEvent(EMPTY_PROGRESS, { kind: "place", place: "cabin" });
    expect(r.unlocked).toEqual(["home-for-the-holidays"]);
    expect(r.xpGained).toBe(25 + 50);
  });

  test("visiting the library unlocks bookworm", () => {
    const r = applyEvent(EMPTY_PROGRESS, { kind: "place", place: "library" });
    expect(r.unlocked).toEqual(["bookworm"]);
    expect(r.xpGained).toBe(25 + 50);
  });

  const flagCases: Array<[(typeof FLAGS)[number], AchievementId, number]> = [
    ["moved", "first-steps", 10],
    ["letter-sent", "pen-pal", 100],
    ["skated", "ice-dancer", 40],
    ["snowball-hit", "sharpshooter", 40],
    ["fox-petted", "fox-friend", 30],
    ["resume-read", "scholar", 40],
  ];
  for (const [flag, achievement, bonus] of flagCases) {
    test(`flag ${flag} unlocks ${achievement}`, () => {
      const r = applyEvent(EMPTY_PROGRESS, { kind: "flag", flag });
      expect(r.progress.flags).toEqual([flag]);
      expect(r.unlocked).toEqual([achievement]);
      expect(r.progress.achievements).toEqual([achievement]);
      expect(r.xpGained).toBe(20 + bonus);
      expect(r.progress.xp).toBe(20 + bonus);
    });
  }

  test("the third page unlocks deep-diver, not the second", () => {
    const two = run(EMPTY_PROGRESS, [
      { kind: "page", path: "/a" },
      { kind: "page", path: "/b" },
    ]);
    expect(two.unlocked).toEqual([]);
    const third = applyEvent(two.progress, { kind: "page", path: "/c" });
    expect(third.unlocked).toEqual(["deep-diver"]);
    expect(third.xpGained).toBe(30 + 80);
    expect(third.progress.xp).toBe(90 + 80);
  });

  test("visiting all nine places unlocks explorer on the last one", () => {
    const allButLast = PLACES.slice(0, -1).map(
      (place): GameEvent => ({ kind: "place", place }),
    );
    const before = run(EMPTY_PROGRESS, allButLast);
    expect(before.progress.achievements).not.toContain("explorer");
    const lastPlace = PLACES[PLACES.length - 1];
    if (lastPlace === undefined) throw new Error("PLACES is empty");
    const last = applyEvent(before.progress, {
      kind: "place",
      place: lastPlace,
    });
    expect(last.unlocked).toEqual(["explorer"]);
    expect(last.xpGained).toBe(25 + 120);
    // 9 places + home-for-the-holidays + bookworm + explorer
    expect(last.progress.xp).toBe(9 * 25 + 50 + 50 + 120);
  });
});

describe("completion achievements", () => {
  test("santas-helper unlocks when the last present of a known total is found", () => {
    const setup = run(EMPTY_PROGRESS, [
      { kind: "totals", presents: 2, signposts: 0 },
      { kind: "present", projectId: "a" },
    ]);
    expect(setup.progress.achievements).not.toContain("santas-helper");
    const r = applyEvent(setup.progress, { kind: "present", projectId: "b" });
    expect(r.unlocked).toEqual(["santas-helper"]);
    expect(r.xpGained).toBe(40 + 150);
  });

  test("santas-helper never unlocks while the present total is zero", () => {
    const { progress } = run(EMPTY_PROGRESS, [
      { kind: "present", projectId: "a" },
      { kind: "present", projectId: "b" },
    ]);
    expect(progress.achievements).not.toContain("santas-helper");
  });

  test("a later totals event completing the presents unlocks santas-helper", () => {
    const setup = run(EMPTY_PROGRESS, [
      { kind: "present", projectId: "a" },
      { kind: "present", projectId: "b" },
    ]);
    const r = applyEvent(setup.progress, {
      kind: "totals",
      presents: 2,
      signposts: 0,
    });
    expect(r.unlocked).toEqual(["santas-helper"]);
    expect(r.xpGained).toBe(150);
    expect(r.progress.xp).toBe(setup.progress.xp + 150);
  });

  test("a totals event below the found count still completes (found >= total)", () => {
    const setup = run(EMPTY_PROGRESS, [
      { kind: "present", projectId: "a" },
      { kind: "present", projectId: "b" },
    ]);
    const r = applyEvent(setup.progress, {
      kind: "totals",
      presents: 1,
      signposts: 0,
    });
    expect(r.unlocked).toEqual(["santas-helper"]);
  });

  test("a totals event above the found count does not complete presents", () => {
    const setup = run(EMPTY_PROGRESS, [{ kind: "present", projectId: "a" }]);
    const r = applyEvent(setup.progress, {
      kind: "totals",
      presents: 2,
      signposts: 0,
    });
    expect(r.unlocked).toEqual([]);
    expect(r.xpGained).toBe(0);
    expect(r.progress.totals).toEqual({ presents: 2, signposts: 0 });
  });

  test("trailblazer unlocks when every signpost of a known total is read", () => {
    const setup = run(EMPTY_PROGRESS, [
      { kind: "totals", presents: 0, signposts: 2 },
      { kind: "signpost", id: "s1" },
    ]);
    expect(setup.unlocked).toEqual([]);
    const r = applyEvent(setup.progress, { kind: "signpost", id: "s2" });
    expect(r.unlocked).toEqual(["trailblazer"]);
    expect(r.xpGained).toBe(15 + 120);
  });

  test("trailblazer never unlocks while the signpost total is zero", () => {
    const { progress } = run(EMPTY_PROGRESS, [
      { kind: "signpost", id: "s1" },
      { kind: "signpost", id: "s2" },
    ]);
    expect(progress.achievements).not.toContain("trailblazer");
  });

  test("a later totals event completing signposts unlocks trailblazer", () => {
    const setup = run(EMPTY_PROGRESS, [{ kind: "signpost", id: "s1" }]);
    const r = applyEvent(setup.progress, {
      kind: "totals",
      presents: 0,
      signposts: 1,
    });
    expect(r.unlocked).toEqual(["trailblazer"]);
    expect(r.xpGained).toBe(120);
  });

  test("a totals event can complete both collections at once", () => {
    const setup = run(EMPTY_PROGRESS, [
      { kind: "present", projectId: "a" },
      { kind: "signpost", id: "s1" },
    ]);
    const r = applyEvent(setup.progress, {
      kind: "totals",
      presents: 1,
      signposts: 1,
    });
    expect(sorted(r.unlocked)).toEqual(["santas-helper", "trailblazer"]);
    expect(r.xpGained).toBe(150 + 120);
  });
});

describe("applyEvent idempotence", () => {
  const seeded = run(EMPTY_PROGRESS, [
    { kind: "place", place: "cabin" },
    { kind: "present", projectId: "p1" },
    { kind: "signpost", id: "s1" },
    { kind: "page", path: "/a" },
    { kind: "flag", flag: "moved" },
    { kind: "totals", presents: 3, signposts: 4 },
  ]).progress;

  const repeats: GameEvent[] = [
    { kind: "place", place: "cabin" },
    { kind: "present", projectId: "p1" },
    { kind: "signpost", id: "s1" },
    { kind: "page", path: "/a" },
    { kind: "flag", flag: "moved" },
    { kind: "totals", presents: 3, signposts: 4 },
  ];

  for (const event of repeats) {
    test(`a repeated ${event.kind} event returns the same progress object`, () => {
      const r = applyEvent(seeded, event);
      expect(r.progress).toBe(seeded);
      expect(r.xpGained).toBe(0);
      expect(r.unlocked).toEqual([]);
    });
  }

  test("totals equal to the empty totals are a no-op on EMPTY_PROGRESS", () => {
    const r = applyEvent(EMPTY_PROGRESS, {
      kind: "totals",
      presents: 0,
      signposts: 0,
    });
    expect(r.progress).toBe(EMPTY_PROGRESS);
    expect(r.xpGained).toBe(0);
    expect(r.unlocked).toEqual([]);
  });

  test("totals differing in only one field are recorded", () => {
    const r = applyEvent(seeded, {
      kind: "totals",
      presents: 3,
      signposts: 5,
    });
    expect(r.progress).not.toBe(seeded);
    expect(r.progress.totals).toEqual({ presents: 3, signposts: 5 });
  });
});

describe("applyEvent purity", () => {
  test("never mutates its input progress", () => {
    const start = run(EMPTY_PROGRESS, [
      { kind: "place", place: "workshop" },
      { kind: "present", projectId: "a" },
      { kind: "page", path: "/a" },
    ]).progress;
    const snapshot = structuredClone(start);
    const events: GameEvent[] = [
      { kind: "place", place: "cabin" },
      { kind: "present", projectId: "b" },
      { kind: "signpost", id: "s" },
      { kind: "page", path: "/b" },
      { kind: "flag", flag: "moved" },
      { kind: "totals", presents: 2, signposts: 1 },
    ];
    for (const event of events) {
      applyEvent(start, event);
      expect(start).toEqual(snapshot);
    }
  });

  test("never mutates EMPTY_PROGRESS", () => {
    run(EMPTY_PROGRESS, [
      { kind: "place", place: "cabin" },
      { kind: "present", projectId: "a" },
      { kind: "flag", flag: "moved" },
      { kind: "totals", presents: 1, signposts: 1 },
    ]);
    expect(EMPTY_PROGRESS).toEqual({
      xp: 0,
      places: [],
      presents: [],
      signposts: [],
      pages: [],
      flags: [],
      achievements: [],
      totals: { presents: 0, signposts: 0 },
    });
  });

  test("xpGained always equals the xp difference", () => {
    const events: GameEvent[] = [
      { kind: "totals", presents: 1, signposts: 1 },
      { kind: "flag", flag: "moved" },
      { kind: "place", place: "cabin" },
      { kind: "present", projectId: "a" },
      { kind: "signpost", id: "s" },
      { kind: "page", path: "/a" },
      { kind: "page", path: "/a" },
    ];
    let progress = EMPTY_PROGRESS;
    for (const event of events) {
      const r = applyEvent(progress, event);
      expect(r.xpGained).toBe(r.progress.xp - progress.xp);
      const bonus = r.unlocked.reduce(
        (sum, id) => sum + SPEC_ACHIEVEMENT_XP[id],
        0,
      );
      const base = r.progress === progress ? 0 : eventXp(event);
      expect(r.xpGained).toBe(base + bonus);
      progress = r.progress;
    }
  });
});

function eventXp(event: GameEvent): number {
  switch (event.kind) {
    case "place":
      return 25;
    case "present":
      return 40;
    case "signpost":
      return 15;
    case "page":
      return 30;
    case "flag":
      return 20;
    case "totals":
      return 0;
  }
}

describe("merry-christmas", () => {
  const twelve: GameEvent[] = [
    { kind: "totals", presents: 2, signposts: 2 },
    ...PLACES.map((place): GameEvent => ({ kind: "place", place })),
    { kind: "present", projectId: "p1" },
    { kind: "present", projectId: "p2" },
    { kind: "signpost", id: "s1" },
    { kind: "signpost", id: "s2" },
    { kind: "page", path: "/a" },
    { kind: "page", path: "/b" },
    { kind: "page", path: "/c" },
    { kind: "flag", flag: "moved" },
    { kind: "flag", flag: "snowball-hit" },
    { kind: "flag", flag: "skated" },
    { kind: "flag", flag: "fox-petted" },
    { kind: "flag", flag: "resume-read" },
  ];

  test("does not unlock while one of the other 13 is missing", () => {
    const { progress } = run(EMPTY_PROGRESS, twelve);
    expect(progress.achievements.length).toBe(12);
    expect(progress.achievements).not.toContain("pen-pal");
    expect(progress.achievements).not.toContain("merry-christmas");
  });

  test("unlocks in the same call that earns the 13th achievement", () => {
    const before = run(EMPTY_PROGRESS, twelve).progress;
    const r = applyEvent(before, { kind: "flag", flag: "letter-sent" });
    expect(sorted(r.unlocked)).toEqual(["merry-christmas", "pen-pal"]);
    expect(r.xpGained).toBe(20 + 100 + 250);
    expect(sorted(r.progress.achievements)).toEqual(
      Object.keys(SPEC_ACHIEVEMENT_XP).sort(),
    );
  });

  test("a full playthrough totals every event and achievement xp", () => {
    const { progress, xpGained } = run(EMPTY_PROGRESS, [
      ...twelve,
      { kind: "flag", flag: "letter-sent" },
    ]);
    const eventsXp = 9 * 25 + 2 * 40 + 2 * 15 + 3 * 30 + 6 * 20;
    const achievementsXp = Object.values(SPEC_ACHIEVEMENT_XP).reduce(
      (a, b) => a + b,
      0,
    );
    expect(achievementsXp).toBe(1130);
    expect(progress.xp).toBe(eventsXp + achievementsXp);
    expect(xpGained).toBe(eventsXp + achievementsXp);
    expect(progress.achievements.length).toBe(14);
  });
});

describe("levelFor", () => {
  test("level boundaries follow 50*(n-1)^2", () => {
    expect(levelFor(0)).toEqual({ level: 1, floor: 0, next: 50 });
    expect(levelFor(49)).toEqual({ level: 1, floor: 0, next: 50 });
    expect(levelFor(50)).toEqual({ level: 2, floor: 50, next: 200 });
    expect(levelFor(199)).toEqual({ level: 2, floor: 50, next: 200 });
    expect(levelFor(200)).toEqual({ level: 3, floor: 200, next: 450 });
    expect(levelFor(449)).toEqual({ level: 3, floor: 200, next: 450 });
    expect(levelFor(450)).toEqual({ level: 4, floor: 450, next: 800 });
  });

  test("fractional xp just below a boundary stays on the lower level", () => {
    expect(levelFor(49.9)).toEqual({ level: 1, floor: 0, next: 50 });
  });

  test("negative xp behaves like zero", () => {
    expect(levelFor(-1)).toEqual(levelFor(0));
    expect(levelFor(-500)).toEqual({ level: 1, floor: 0, next: 50 });
  });

  test("matches a reference definition over a wide range", () => {
    const threshold = (n: number) => 50 * (n - 1) * (n - 1);
    for (let xp = 0; xp <= 20000; xp += 7) {
      let level = 1;
      while (threshold(level + 1) <= xp) level += 1;
      expect(levelFor(xp)).toEqual({
        level,
        floor: threshold(level),
        next: threshold(level + 1),
      });
    }
  });
});

describe("parseProgress", () => {
  const garbage: Array<[string, unknown]> = [
    ["null", null],
    ["undefined", undefined],
    ["a string", "progress"],
    ["a number", 42],
    ["a boolean", true],
    ["an empty array", []],
    ["an array of junk", [1, "a", { xp: 5 }]],
    ["an empty object", {}],
  ];
  for (const [name, raw] of garbage) {
    test(`${name} gives empty progress`, () => {
      expect(parseProgress(raw)).toEqual(EMPTY_PROGRESS);
    });
  }

  test("a valid progress round-trips through JSON unchanged", () => {
    const { progress } = run(EMPTY_PROGRESS, [
      { kind: "totals", presents: 3, signposts: 2 },
      { kind: "place", place: "cabin" },
      { kind: "place", place: "lake" },
      { kind: "present", projectId: "proj-1" },
      { kind: "signpost", id: "t-1" },
      { kind: "page", path: "/blog/x" },
      { kind: "flag", flag: "moved" },
      { kind: "flag", flag: "skated" },
    ]);
    const parsed = parseProgress(JSON.parse(JSON.stringify(progress)));
    expect(parsed).toEqual(progress);
  });

  test("EMPTY_PROGRESS round-trips through JSON unchanged", () => {
    expect(parseProgress(JSON.parse(JSON.stringify(EMPTY_PROGRESS)))).toEqual(
      EMPTY_PROGRESS,
    );
  });

  test("string lists keep only strings, deduplicated", () => {
    const parsed = parseProgress({
      presents: ["a", 1, "a", null, "b", { id: "c" }, "b"],
      signposts: [true, "s1", "s1"],
      pages: ["/x", 7, "/y", "/x"],
    });
    expect(parsed.presents).toEqual(["a", "b"]);
    expect(parsed.signposts).toEqual(["s1"]);
    expect(parsed.pages).toEqual(["/x", "/y"]);
  });

  test("a list field that is not an array becomes empty", () => {
    const parsed = parseProgress({ presents: "a", places: { cabin: true } });
    expect(parsed.presents).toEqual([]);
    expect(parsed.places).toEqual([]);
  });

  test("places drop unknown ids and duplicates", () => {
    const parsed = parseProgress({
      places: ["cabin", "castle", "cabin", 3, "lake"],
    });
    expect(parsed.places).toEqual(["cabin", "lake"]);
  });

  test("flags drop unknown ids and duplicates", () => {
    const parsed = parseProgress({
      flags: ["moved", "flew", "moved", "letter-sent", null],
    });
    expect(parsed.flags).toEqual(["moved", "letter-sent"]);
  });

  test("achievements drop unknown ids and duplicates", () => {
    const parsed = parseProgress({
      achievements: ["tinkerer", "not-real", "tinkerer", "merry-christmas"],
    });
    expect(parsed.achievements).toEqual(["tinkerer", "merry-christmas"]);
  });

  test("xp is floored", () => {
    expect(parseProgress({ xp: 12.7 }).xp).toBe(12);
  });

  const badNumbers: Array<[string, unknown]> = [
    ["negative", -5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a numeric string", "100"],
    ["null", null],
  ];
  for (const [name, value] of badNumbers) {
    test(`xp that is ${name} becomes 0`, () => {
      expect(parseProgress({ xp: value }).xp).toBe(0);
    });
    test(`totals that are ${name} become 0`, () => {
      expect(
        parseProgress({ totals: { presents: value, signposts: value } }).totals,
      ).toEqual({ presents: 0, signposts: 0 });
    });
  }

  test("totals are floored", () => {
    expect(
      parseProgress({ totals: { presents: 3.9, signposts: 2.1 } }).totals,
    ).toEqual({ presents: 3, signposts: 2 });
  });

  test("missing or malformed totals become zero totals", () => {
    expect(parseProgress({ xp: 10 }).totals).toEqual({
      presents: 0,
      signposts: 0,
    });
    expect(parseProgress({ totals: "x" }).totals).toEqual({
      presents: 0,
      signposts: 0,
    });
    expect(parseProgress({ totals: null }).totals).toEqual({
      presents: 0,
      signposts: 0,
    });
  });

  test("one field's garbage does not discard the valid fields", () => {
    const parsed = parseProgress({
      xp: 140,
      places: ["cabin"],
      presents: "nope",
      totals: { presents: 4, signposts: -1 },
    });
    expect(parsed).toEqual({
      xp: 140,
      places: ["cabin"],
      presents: [],
      signposts: [],
      pages: [],
      flags: [],
      achievements: [],
      totals: { presents: 4, signposts: 0 },
    });
  });
});
