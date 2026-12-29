import { describe, expect, test } from "bun:test";
import { canonicalUrl, dedupe, similar, titleWords } from "./dedupe";
import type { NewsItem } from "./types";

const item = (overrides: Partial<NewsItem>): NewsItem => ({
  id: "x",
  source: "yahoo",
  publisher: "P",
  title: "Nvidia beats estimates as data center revenue jumps 60%",
  url: "https://example.com/a",
  time: 1_000,
  symbols: ["NVDA"],
  ...overrides,
});

describe("dedupe", () => {
  test("strips tracking parameters and www when comparing links", () => {
    expect(canonicalUrl("https://www.x.com/story/?utm_source=a&id=7#top")).toBe(
      canonicalUrl("https://x.com/story?id=7"),
    );
  });

  test("treats near-identical headlines as one story", () => {
    expect(
      similar(
        titleWords(
          "Nvidia beats estimates as data center revenue jumps 60% - Reuters",
        ),
        titleWords("Nvidia Beats Estimates as Data-Center Revenue Jumps 60%"),
      ),
    ).toBe(true);
    expect(
      similar(
        titleWords("Nvidia beats estimates as data center revenue jumps"),
        titleWords("Apple unveils new iPhone lineup at September event"),
      ),
    ).toBe(false);
  });

  test("the filing keeps its headline, every source adds symbols, earliest time wins", () => {
    const merged = dedupe([
      item({
        id: "g",
        source: "google",
        url: "https://news.example/a",
        time: 900,
        symbols: ["NVDA"],
      }),
      item({
        id: "s",
        source: "sec",
        url: "https://sec.gov/x",
        time: 1_200,
        symbols: ["AMD"],
      }),
      item({
        id: "o",
        title: "Unrelated headline about something else entirely",
        url: "https://o.example/b",
        time: 500,
      }),
    ]);
    expect(merged).toHaveLength(2);
    const story = merged.find((entry) => entry.id === "s");
    expect(story?.symbols.sort()).toEqual(["AMD", "NVDA"]);
    expect(story?.time).toBe(900);
  });
});

describe("how many sources carried a story", () => {
  const copy = (id: string, source: NewsItem["source"]) =>
    item({ id, source, url: `https://${id}.example/story` });

  test("a story from two sources has two reports", () => {
    const merged = dedupe([copy("a", "yahoo"), copy("b", "google")]);
    expect(merged.map((story) => story.reports)).toEqual([2]);
  });

  test("a source that repeats a story counts once", () => {
    const merged = dedupe([
      copy("a", "yahoo"),
      copy("b", "google"),
      copy("c", "google"),
      copy("d", "finnhub"),
      copy("e", "yahoo"),
    ]);
    expect(merged.map((story) => story.reports)).toEqual([3]);
  });

  test("the count does not depend on the order the copies arrive in", () => {
    const copies = [
      copy("a", "google"),
      copy("b", "google"),
      copy("c", "sec"),
      copy("d", "wires"),
    ];
    expect(dedupe(copies).map((story) => story.reports)).toEqual([3]);
    expect(dedupe(copies.toReversed()).map((story) => story.reports)).toEqual([
      3,
    ]);
  });

  test("copies that share a link but not a headline are counted too", () => {
    const merged = dedupe([
      item({ id: "a", source: "yahoo" }),
      item({
        id: "b",
        source: "finnhub",
        title: "Chipmaker tops forecasts on demand for servers",
        url: "https://www.example.com/a?utm_source=feed",
      }),
    ]);
    expect(merged.map((story) => story.reports)).toEqual([2]);
  });

  test("a story from one source has no count", () => {
    const [story] = dedupe([copy("a", "yahoo")]);
    expect(story?.id).toBe("a");
    expect(story?.reports).toBeUndefined();
  });

  test("a story repeated by its only source has no count", () => {
    const merged = dedupe([copy("a", "yahoo"), copy("b", "yahoo")]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.reports).toBeUndefined();
  });

  test("one merged story does not give its count to another", () => {
    const merged = dedupe([
      copy("a", "yahoo"),
      copy("b", "google"),
      item({
        id: "other",
        title: "Apple unveils new iPhone lineup at September event",
        url: "https://other.example/apple",
      }),
    ]);
    expect(merged).toHaveLength(2);
    expect(
      merged.find((story) => story.id === "other")?.reports,
    ).toBeUndefined();
  });
});
