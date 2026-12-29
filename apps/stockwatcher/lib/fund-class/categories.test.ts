import { describe, expect, test } from "bun:test";
import { categoryNames, fundCategories, plainCategory } from "./categories";

const abbreviated: [string, string][] = [
  ["Trading--Inverse Debt", "Inverse Debt"],
  ["Trading--Miscellaneous", "Miscellaneous Trading"],
  ["Diversified Emerging Mkts", "Diversified Emerging Markets"],
  ["Pacific/Asia ex-Japan Stk", "Pacific/Asia ex-Japan Stock"],
  ["Muni National Interm", "Muni National Intermediate"],
];
const plain = [
  "Large Blend",
  "Intermediate Government",
  "Europe Stock",
  "Pacific/Asia ex-Japan Stock",
  "Diversified Emerging Markets",
  "Miscellaneous Trading",
];

describe("a category in plain words", () => {
  test.each(abbreviated)("%s is %s", (name, expected) => {
    expect(plainCategory(name)).toBe(expected);
  });

  test.each(plain)("%s stays as it is", (name) => {
    expect(plainCategory(name)).toBe(name);
  });

  test("does not change when spelled out again", () => {
    for (const name of [...abbreviated.map(([given]) => given), ...plain]) {
      const once = plainCategory(name);
      expect([name, plainCategory(once)]).toEqual([name, once]);
    }
  });
});

describe("the known categories", () => {
  test("each name is there once", () => {
    expect(categoryNames.length).toBeGreaterThan(0);
    expect(categoryNames).toEqual([...new Set(categoryNames)]);
    expect(categoryNames.toSorted()).toEqual(
      Object.keys(fundCategories).toSorted(),
    );
  });

  test("each has a description", () => {
    expect(
      categoryNames.filter((name) => !fundCategories[name]?.trim()),
    ).toEqual([]);
  });

  test("each is in plain words already", () => {
    expect(categoryNames.map(plainCategory)).toEqual(categoryNames);
  });
});
