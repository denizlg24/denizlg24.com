import { describe, expect, test } from "bun:test";
import {
  type AskedShop,
  type Decision,
  type KnownCategory,
  type Models,
  type Placement,
  type Proposal,
  placeShops,
} from "./place";

const CATEGORIES: KnownCategory[] = [
  { id: "c-groceries", name: "Groceries", hint: "Supermarkets and bakeries" },
  { id: "c-pets", name: "Pets", hint: null },
  { id: "c-fun", name: "Fun", hint: null },
];

function shop(key: string): AskedShop {
  return { key, text: key.toUpperCase(), amount: "€12" };
}

/** Pretend models: a missing answer map means the model is down. */
function run(input: {
  shops: string[];
  decisions?: Record<string, Decision>;
  proposals?: Record<string, Proposal>;
  categories?: KnownCategory[];
}) {
  const asked: Record<keyof Models, string[][]> = { decide: [], propose: [] };
  const answer = async <T>(answers: Record<string, T> | undefined) => {
    if (!answers) throw new Error("model down");
    return new Map(Object.entries(answers));
  };
  const models: Models = {
    decide: (shops) => {
      asked.decide.push(shops.map(({ key }) => key));
      return answer(input.decisions);
    },
    propose: (shops) => {
      asked.propose.push(shops.map(({ key }) => key));
      return answer(input.proposals);
    },
  };
  return placeShops({
    shops: input.shops.map(shop),
    categories: input.categories ?? CATEGORIES,
    models,
  }).then((placements) => ({
    asked,
    placements,
    of: (key: string): Placement | undefined => {
      const found = placements.filter((item) => item.key === key);
      expect(found.length).toBeLessThanOrEqual(1);
      return found[0];
    },
  }));
}

const NONE: Decision = { category: null, confidence: 0.99 };
const fresh = (category: string, hint = "A hint"): Proposal => ({
  verdict: "new",
  category,
  hint,
});

function household(size: number): KnownCategory[] {
  return Array.from({ length: size }, (_, index) => ({
    id: `c-${index}`,
    name: `Kind ${String.fromCharCode(65 + (index % 26))}${index}x`,
    hint: null,
  }));
}

describe("the decision model", () => {
  test("settles a shop it is sure of, and the second model never hears of it", async () => {
    const { of, asked } = await run({
      shops: ["lidl"],
      decisions: { lidl: { category: "Groceries", confidence: 0.95 } },
      proposals: { lidl: fresh("Supermarkets") },
    });
    expect(of("lidl")).toEqual({
      key: "lidl",
      kind: "known",
      categoryId: "c-groceries",
      confidence: 0.95,
    });
    expect(asked.decide).toEqual([["lidl"]]);
    expect(asked.propose.flat()).toEqual([]);
  });

  test("is sure at exactly 0.8", async () => {
    const { of, asked } = await run({
      shops: ["lidl"],
      decisions: { lidl: { category: "Groceries", confidence: 0.8 } },
      proposals: {},
    });
    expect(of("lidl")).toMatchObject({ categoryId: "c-groceries" });
    expect(asked.propose.flat()).toEqual([]);
  });

  test.each([
    ["is less than 0.8 sure", { category: "Groceries", confidence: 0.79 }],
    ["says no category fits", NONE],
    [
      "names a category that is not there",
      { category: "Boats", confidence: 1 },
    ],
  ])("hands over a shop when it %s", async (_, decision) => {
    const { of, asked } = await run({
      shops: ["zoo"],
      decisions: { zoo: decision },
      proposals: { zoo: { verdict: "existing", category: "Fun", hint: "" } },
    });
    expect(asked.propose).toEqual([["zoo"]]);
    expect(of("zoo")).toMatchObject({ kind: "known", categoryId: "c-fun" });
  });

  test("hands over only the shops it could not settle", async () => {
    const { asked, placements } = await run({
      shops: ["lidl", "school"],
      decisions: {
        lidl: { category: "Groceries", confidence: 0.9 },
        school: NONE,
      },
      proposals: { school: fresh("Education") },
    });
    expect(asked.propose).toEqual([["school"]]);
    expect(placements.map(({ key }) => key).sort()).toEqual(["lidl", "school"]);
  });
});

describe("the second model", () => {
  const second = async (proposal: Proposal, categories = CATEGORIES) =>
    (
      await run({
        shops: ["shop"],
        decisions: { shop: NONE },
        proposals: { shop: proposal },
        categories,
      })
    ).of("shop");

  test("can make a new category, with a name and a hint", async () => {
    expect(await second(fresh("Education", "Schools and courses"))).toEqual({
      key: "shop",
      kind: "new",
      name: "Education",
      hint: "Schools and courses",
    });
  });

  test("starts a new name with a capital", async () => {
    expect(await second(fresh("education"))).toMatchObject({
      kind: "new",
      name: "Education",
    });
  });

  test("can be unsure, with its likeliest category", async () => {
    expect(
      await second({ verdict: "unsure", category: "Fun", hint: "" }),
    ).toEqual({ key: "shop", kind: "unsure", categoryId: "c-fun" });
  });

  test.each(["", "Boats"])(
    "can be unsure without one (%p)",
    async (category) => {
      expect(await second({ verdict: "unsure", category, hint: "" })).toEqual({
        key: "shop",
        kind: "unsure",
        categoryId: null,
      });
    },
  );

  test.each([
    ["Pets", "c-pets"],
    ["pet", "c-pets"],
    ["PETS", "c-pets"],
    ["groceries", "c-groceries"],
  ])("does not make %s again", async (name, categoryId) => {
    expect(await second(fresh(name))).toMatchObject({
      kind: "known",
      categoryId,
    });
  });

  test("does not make a plural of a singular that is there", async () => {
    expect(
      await second(fresh("Books"), [
        { id: "c-book", name: "Book", hint: null },
      ]),
    ).toMatchObject({ kind: "known", categoryId: "c-book" });
  });

  test("makes a name of 30 characters and waits on one of 31", async () => {
    const name = `E${"d".repeat(29)}`;
    expect(await second(fresh(name))).toMatchObject({ kind: "new", name });
    expect(await second(fresh(`${name}d`))).toMatchObject({ kind: "unsure" });
  });

  test("makes the 40th category and waits instead of the 41st", async () => {
    expect(await second(fresh("Education"), household(39))).toMatchObject({
      kind: "new",
    });
    expect(await second(fresh("Education"), household(40))).toMatchObject({
      kind: "unsure",
    });
  });

  test("still uses the categories of a full household", async () => {
    const full = [...household(39), { id: "c-pets", name: "Pets", hint: null }];
    expect(await second(fresh("pet"), full)).toMatchObject({
      kind: "known",
      categoryId: "c-pets",
    });
  });
});

test("two shops given the same new name share it", async () => {
  const { placements } = await run({
    shops: ["school", "college"],
    decisions: { school: NONE, college: NONE },
    proposals: { school: fresh("Education"), college: fresh("education") },
  });
  expect(placements).toHaveLength(2);
  expect(
    placements.map((item) => (item.kind === "new" ? item.name : item.kind)),
  ).toEqual(["Education", "Education"]);
});

test("one answer never takes a household past 40", async () => {
  const { placements } = await run({
    shops: ["school", "boat"],
    decisions: { school: NONE, boat: NONE },
    proposals: { school: fresh("Education"), boat: fresh("Sailing") },
    categories: household(39),
  });
  expect(placements.map(({ kind }) => kind).sort()).toEqual(["new", "unsure"]);
});

describe("when a model fails", () => {
  test("the second takes every shop if the first is down", async () => {
    const { asked, of } = await run({
      shops: ["lidl", "school"],
      proposals: {
        lidl: { verdict: "existing", category: "Groceries", hint: "" },
        school: fresh("Education"),
      },
    });
    expect(asked.propose.flat().sort()).toEqual(["lidl", "school"]);
    expect(of("lidl")).toMatchObject({ categoryId: "c-groceries" });
    expect(of("school")).toMatchObject({ kind: "new", name: "Education" });
  });

  test("its shops are left out if the second is down, and sure ones stay", async () => {
    const { placements } = await run({
      shops: ["lidl", "school"],
      decisions: {
        lidl: { category: "Groceries", confidence: 0.9 },
        school: NONE,
      },
    });
    expect(placements.map(({ key }) => key)).toEqual(["lidl"]);
  });

  test("nothing is placed if both are down", async () => {
    expect((await run({ shops: ["lidl", "school"] })).placements).toEqual([]);
  });
});

test("no shops ask no model", async () => {
  const { asked, placements } = await run({
    shops: [],
    decisions: {},
    proposals: {},
  });
  expect(placements).toEqual([]);
  expect(asked).toEqual({ decide: [], propose: [] });
});

test("answers about shops nobody asked about are ignored", async () => {
  const { placements } = await run({
    shops: ["lidl", "school"],
    decisions: {
      lidl: { category: "Groceries", confidence: 0.9 },
      ghost: { category: "Fun", confidence: 1 },
      school: NONE,
    },
    proposals: { school: fresh("Education"), phantom: fresh("Hauntings") },
  });
  expect(placements.map(({ key }) => key).sort()).toEqual(["lidl", "school"]);
});
