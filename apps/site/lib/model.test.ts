import { describe, expect, test } from "bun:test";
import {
  attentionLinks,
  nextTokens,
  sampleToken,
  type Token,
  tagCounts,
} from "./model";

const counts = new Map([
  ["next", 1],
  ["react", 6],
  ["hono", 3],
]);

function total(tokens: readonly Token[]) {
  return tokens.reduce((sum, { probability }) => sum + probability, 0);
}

function probabilities(temperature: number, from = counts) {
  return new Map(
    nextTokens(from, temperature).map((t) => [t.token, t.probability]),
  );
}

describe("tagCounts", () => {
  test("counts the projects with each tag", () => {
    const result = tagCounts([
      { tags: ["react", "hono"] },
      { tags: ["react"] },
      { tags: [] },
      { tags: ["react", "go"] },
    ]);

    expect(result).toEqual(
      new Map([
        ["react", 3],
        ["hono", 1],
        ["go", 1],
      ]),
    );
  });

  test("counts a tag repeated within a project once", () => {
    const result = tagCounts([
      { tags: ["react", "react", "react"] },
      { tags: ["react"] },
    ]);

    expect(result).toEqual(new Map([["react", 2]]));
  });

  test("counts nothing for no projects", () => {
    expect(tagCounts([]).size).toBe(0);
  });
});

describe("nextTokens", () => {
  test("is proportional to the counts at temperature 1", () => {
    const tokens = nextTokens(counts, 1);

    expect(tokens.map(({ token }) => token)).toEqual(["react", "hono", "next"]);
    expect(tokens[0].probability).toBeCloseTo(0.6, 9);
    expect(tokens[1].probability).toBeCloseTo(0.3, 9);
    expect(tokens[2].probability).toBeCloseTo(0.1, 9);
  });

  // A softmax over log-counts raises each count to 1 / temperature.
  test.each([0.25, 0.5, 2, 4])(
    "is a softmax over log-counts at temperature %p",
    (temperature) => {
      const powers = [6, 3, 1].map((count) => count ** (1 / temperature));
      const sum = powers.reduce((a, b) => a + b, 0);

      nextTokens(counts, temperature).forEach(({ probability }, i) => {
        expect(probability).toBeCloseTo(powers[i] / sum, 9);
      });
    },
  );

  test.each([0, 1e-12, 0.001, 0.2, 1, 3, 1000])(
    "gives finite probabilities summing to 1 at temperature %p",
    (temperature) => {
      const tokens = nextTokens(counts, temperature);

      expect(tokens).toHaveLength(3);
      for (const { probability } of tokens) {
        expect(probability).toBeGreaterThanOrEqual(0);
        expect(probability).toBeLessThanOrEqual(1 + 1e-9);
      }
      expect(total(tokens)).toBeCloseTo(1, 9);
    },
  );

  test("sharpens towards the most common as the temperature falls", () => {
    const top = [2, 1, 0.5, 0.1].map(
      (temperature) => probabilities(temperature).get("react") ?? 0,
    );

    expect(top).toEqual(top.toSorted((a, b) => a - b));
    expect(new Set(top).size).toBe(4);
    expect(probabilities(0).get("react")).toBeCloseTo(1, 6);
  });

  test("flattens towards uniform as the temperature rises", () => {
    for (const probability of probabilities(1e6).values())
      expect(probability).toBeCloseTo(1 / 3, 4);
  });

  test("splits a tie evenly at temperature zero", () => {
    const tied = new Map([
      ["b", 5],
      ["a", 5],
      ["c", 1],
    ]);

    expect(probabilities(0, tied).get("a")).toBeCloseTo(0.5, 6);
    expect(probabilities(0, tied).get("b")).toBeCloseTo(0.5, 6);
  });

  test("stays finite with large counts near temperature zero", () => {
    const large = new Map([
      ["a", 1e9],
      ["b", 1e9 - 1],
    ]);
    const tokens = nextTokens(large, 1e-9);

    expect(total(tokens)).toBeCloseTo(1, 9);
  });

  test.each([0, 0.5, 1, 5])(
    "sorts by probability, then by name, at temperature %p",
    (temperature) => {
      const tokens = nextTokens(
        new Map([
          ["zig", 2],
          ["go", 2],
          ["css", 1],
          ["rust", 4],
          ["bun", 2],
          ["ada", 1],
        ]),
        temperature,
      );
      const sorted = tokens.toSorted(
        (a, b) => b.probability - a.probability || (a.token < b.token ? -1 : 1),
      );

      expect(tokens).toEqual(sorted);
      expect(tokens.map(({ token }) => token)).toEqual([
        "rust",
        "bun",
        "go",
        "zig",
        "ada",
        "css",
      ]);
    },
  );

  test("leaves out zero counts", () => {
    const tokens = nextTokens(
      new Map([
        ["react", 1],
        ["cobol", 0],
        ["hono", 1],
      ]),
      1,
    );

    expect(tokens).toEqual([
      { token: "hono", probability: 0.5 },
      { token: "react", probability: 0.5 },
    ]);
  });

  test("has no tokens without counts", () => {
    expect(nextTokens(new Map(), 1)).toEqual([]);
    expect(nextTokens(new Map([["cobol", 0]]), 1)).toEqual([]);
    expect(nextTokens(new Map(), 0)).toEqual([]);
  });
});

describe("sampleToken", () => {
  const tokens: Token[] = [
    { token: "small", probability: 0.2 },
    { token: "large", probability: 0.5 },
    { token: "medium", probability: 0.3 },
  ];

  test.each([
    [0, "small"],
    [0.19, "small"],
    [0.21, "large"],
    [0.69, "large"],
    [0.71, "medium"],
    [0.99, "medium"],
  ])("draws at %p from the list in order: %s", (random, expected) => {
    expect(sampleToken(tokens, random)).toBe(expected);
  });

  test.each([1 - Number.EPSILON / 2, 1])(
    "still draws a token at %p",
    (random) => {
      expect(sampleToken(tokens, random)).toBe("medium");
    },
  );

  test("draws a token where rounding leaves the sum under 1", () => {
    const thirds = ["a", "b", "c"].map((token) => ({
      token,
      probability: 0.333,
    }));

    expect(sampleToken(thirds, 0.9999)).toBe("c");
  });

  test("draws each token as often as its probability", () => {
    const draws = 10_000;
    const seen = new Map<string | undefined, number>();
    for (let i = 0; i < draws; i++) {
      const token = sampleToken(tokens, (i + 0.5) / draws);
      seen.set(token, (seen.get(token) ?? 0) + 1);
    }

    expect(seen.size).toBe(3);
    for (const { token, probability } of tokens)
      expect((seen.get(token) ?? 0) / draws).toBeCloseTo(probability, 3);
  });

  test("draws nothing from an empty list", () => {
    expect(sampleToken([], 0)).toBeUndefined();
    expect(sampleToken([], 0.5)).toBeUndefined();
  });

  test("draws from what nextTokens returns", () => {
    const names = [...counts.keys()];
    for (const temperature of [0, 0.5, 1, 10])
      for (const random of [0, 0.5, 1])
        expect(names).toContain(
          sampleToken(nextTokens(counts, temperature), random) ?? "",
        );
  });
});

describe("attentionLinks", () => {
  test("weighs each pair by the tags it shares", () => {
    const links = attentionLinks([
      { tags: ["react", "hono", "bun"] },
      { tags: ["hono", "bun"] },
      { tags: ["go"] },
      { tags: ["go", "react"] },
    ]).toSorted((a, b) => a.from - b.from || a.to - b.to);

    expect(links.map(({ from, to }) => [from, to])).toEqual([
      [0, 1],
      [0, 3],
      [2, 3],
    ]);
    expect(links[0].weight).toBeCloseTo(2 / Math.sqrt(6), 9);
    expect(links[1].weight).toBeCloseTo(1 / Math.sqrt(6), 9);
    expect(links[2].weight).toBeCloseTo(1 / Math.sqrt(2), 9);
  });

  test("gives the same tags in any order full weight", () => {
    const [link] = attentionLinks([
      { tags: ["react", "bun"] },
      { tags: ["bun", "react"] },
    ]);

    expect(link.weight).toBeCloseTo(1, 9);
  });

  test("counts a repeated tag once", () => {
    const links = attentionLinks([
      { tags: ["react", "react", "bun", "bun"] },
      { tags: ["react", "react"] },
    ]);

    expect(links).toHaveLength(1);
    expect(links[0].weight).toBeCloseTo(1 / Math.sqrt(2), 9);
  });

  test("links nothing without a shared tag", () => {
    expect(attentionLinks([])).toEqual([]);
    expect(attentionLinks([{ tags: ["react"] }])).toEqual([]);
    expect(attentionLinks([{ tags: ["react"] }, { tags: ["go"] }])).toEqual([]);
    expect(attentionLinks([{ tags: [] }, { tags: [] }])).toEqual([]);
  });
});
