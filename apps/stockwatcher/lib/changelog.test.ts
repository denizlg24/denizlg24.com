import { describe, expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { z } from "zod";
import { viewFromHash } from "@/components/shell/nav";
import {
  type ChangelogFeature,
  hasNews,
  latestRelease,
  type Release,
  releases,
} from "./changelog";
import { workspaceSchema } from "./models";
import {
  ibkrFunctions,
  ibkrMarketTab,
  marketTabs,
  monitorFunctions,
  parseCommand,
  securityFunctions,
} from "./terminal";

const mediaRoot = join(import.meta.dir, "../public/changelog");
const maxIdLength = 80;

const features = releases.flatMap((release: Release) =>
  release.features.map((feature: ChangelogFeature) => ({
    name: `${release.id}/${feature.id}`,
    feature,
  })),
);

const links = features.flatMap(({ name, feature }) =>
  feature.open === undefined ? [] : [{ name, open: feature.open }],
);

const linkParams = (open: string) =>
  new URLSearchParams(open.split("?").slice(1).join("?"));

/** Matches names exactly: production's disk is case-sensitive, macOS's is not. */
function hasContent(file: string) {
  const path = join(mediaRoot, file);
  try {
    return (
      readdirSync(dirname(path)).includes(basename(path)) &&
      statSync(path).size > 0
    );
  } catch {
    return false;
  }
}

describe("changelog releases", () => {
  test("there is at least one release, so the checks below are not vacuous", () => {
    expect(releases.length).toBeGreaterThan(0);
  });

  test("release ids are unique", () => {
    const ids = releases.map((release) => release.id);
    expect(ids).toEqual([...new Set(ids)]);
  });

  test("release ids fit what a workspace can remember", () => {
    for (const { id } of releases) {
      expect(id.trim()).not.toBe("");
      expect(id.length).toBeLessThanOrEqual(maxIdLength);
      expect(workspaceSchema.shape.changelogSeen.parse(id)).toBe(id);
    }
  });

  test("dates are real calendar days written YYYY-MM-DD", () => {
    for (const { date } of releases) {
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const parsed = new Date(`${date}T00:00:00Z`);
      expect(Number.isNaN(parsed.getTime())).toBe(false);
      // An impossible day such as 2026-02-30 rolls over to another date.
      expect(parsed.toISOString().slice(0, 10)).toBe(date);
    }
  });

  test("releases run newest first", () => {
    const dates = releases.map((release) => release.date);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  test("the latest release is the newest one's id", () => {
    expect(latestRelease).toBe(releases[0].id);
  });

  test("every release has a title and at least one feature", () => {
    for (const release of releases) {
      expect(release.title.trim()).not.toBe("");
      expect(release.features.length).toBeGreaterThan(0);
    }
  });

  test("feature ids are unique within a release and leave 'also' free", () => {
    for (const release of releases) {
      const ids = release.features.map((feature) => feature.id);
      expect(ids).toEqual([...new Set(ids)]);
      expect(ids).not.toContain("also");
    }
  });

  test("every feature has a title and a body", () => {
    const blank = features
      .filter(
        ({ feature }) =>
          feature.title.trim() === "" || feature.body.trim() === "",
      )
      .map(({ name }) => name);
    expect(blank).toEqual([]);
  });

  test("every line about the live IBKR screens says something", () => {
    const blank = releases
      .filter(({ ibkr }) => ibkr?.some((line) => line.trim() === ""))
      .map(({ id }) => id);
    expect(blank).toEqual([]);
  });
});

describe("changelog media", () => {
  test("every picture and clip has a still on disk", () => {
    const missing = features.flatMap(({ feature: { media } }) =>
      media && !hasContent(`${media.file}.jpg`) ? [`${media.file}.jpg`] : [],
    );
    expect(missing).toEqual([]);
  });

  test("every clip has its video on disk", () => {
    const missing = features.flatMap(({ feature: { media } }) =>
      media?.kind === "clip" && !hasContent(`${media.file}.mp4`)
        ? [`${media.file}.mp4`]
        : [],
    );
    expect(missing).toEqual([]);
  });

  test("all media carry alt text", () => {
    const silent = features
      .filter(({ feature: { media } }) => media && media.alt.trim() === "")
      .map(({ name }) => name);
    expect(silent).toEqual([]);
  });
});

describe("changelog links", () => {
  test("an unknown screen does not resolve, so the next check can fail", () => {
    expect(viewFromHash("no-such-screen?fn=SECT")).toBeUndefined();
  });

  test("every link opens the screen it names", () => {
    for (const { name, open } of links) {
      const view: string | undefined = viewFromHash(open);
      expect({ name, view }).toEqual({
        name,
        view: open.split("?")[0],
      });
    }
  });

  test("a link to a function names one its screen has", () => {
    const codes: Record<string, readonly string[]> = {
      security: securityFunctions.map((item) => item.code),
      monitor: monitorFunctions.map((item) => item.code),
      markets: marketTabs.map((item) => item.code),
    };
    for (const { name, open } of links) {
      const fn = linkParams(open).get("fn");
      const known = codes[open.split("?")[0]];
      if (fn !== null && known) {
        expect({ name, fn, exists: known.includes(fn) }).toEqual({
          name,
          fn,
          exists: true,
        });
      }
    }
  });

  test("no link points at an IBKR screen, hidden while the feeds are off", () => {
    const ibkrScreens = new Set<string>([
      ...ibkrFunctions.map((item) => item.code),
      ibkrMarketTab.code,
      "GOVS",
    ]);
    const leaks = links
      .filter(({ open }) =>
        [...linkParams(open).values()].some((value) =>
          ibkrScreens.has(value.toUpperCase()),
        ),
      )
      .map(({ name, open }) => `${name}: ${open}`);
    expect(leaks).toEqual([]);
  });
});

describe("whether there is news", () => {
  const older = "2000-01-an-older-release";

  test("someone who has not finished the tour gets no changelog", () => {
    for (const changelogSeen of [null, older, latestRelease]) {
      expect(hasNews({ tourSeen: false, changelogSeen })).toBe(false);
    }
  });

  test("someone who knew the app before the changelog existed has news", () => {
    expect(hasNews({ tourSeen: true, changelogSeen: null })).toBe(true);
  });

  test("someone who last saw an older release has news", () => {
    for (const id of [older, ...releases.slice(1).map(({ id }) => id)]) {
      expect(hasNews({ tourSeen: true, changelogSeen: id })).toBe(true);
    }
  });

  test("someone who saw the latest release has none", () => {
    expect(hasNews({ tourSeen: true, changelogSeen: latestRelease })).toBe(
      false,
    );
  });
});

describe("changelog command", () => {
  for (const input of [
    "WHATSNEW",
    "whatsnew",
    "WhatsNew",
    "CHANGELOG",
    "changelog",
    "ChangeLog",
  ]) {
    test(`${input} opens the changelog`, () => {
      expect(parseCommand(input)).toEqual({ kind: "changelog" });
    });
  }

  test("it opens the changelog from a security's screen too", () => {
    expect(parseCommand("WHATSNEW", "AAPL")).toEqual({ kind: "changelog" });
    expect(parseCommand("CHANGELOG", "AAPL")).toEqual({ kind: "changelog" });
  });

  test("TOUR still opens the tour", () => {
    expect(parseCommand("TOUR")).toEqual({ kind: "tour" });
    expect(parseCommand("tour")).toEqual({ kind: "tour" });
  });
});

describe("the release a workspace remembers", () => {
  const saved: z.input<typeof workspaceSchema> = {
    watchlists: [],
    books: [],
    trades: [],
    notes: [],
    alerts: [],
    requests: [],
    settings: { theme: "system", home: "overview", refresh: true },
  };

  test("is null in a workspace saved before the changelog existed", () => {
    expect(workspaceSchema.parse(saved).changelogSeen).toBeNull();
  });

  test("shows the changelog once to an existing user, then not again", () => {
    const before = workspaceSchema.parse({ ...saved, tourSeen: true });
    expect(hasNews(before)).toBe(true);
    const after = workspaceSchema.parse({
      ...before,
      changelogSeen: latestRelease,
    });
    expect(after.changelogSeen).toBe(latestRelease);
    expect(hasNews(after)).toBe(false);
  });

  test("may be null or an id of up to 80 characters", () => {
    for (const changelogSeen of [null, "2026-12", "x".repeat(maxIdLength)]) {
      expect(
        workspaceSchema.parse({ ...saved, changelogSeen }).changelogSeen,
      ).toBe(changelogSeen);
    }
  });

  test("is refused past 80 characters", () => {
    const changelogSeen = "x".repeat(maxIdLength + 1);
    expect(workspaceSchema.safeParse({ ...saved, changelogSeen }).success).toBe(
      false,
    );
  });
});
