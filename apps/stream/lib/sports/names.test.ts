import { describe, expect, test } from "bun:test";

import { teamsInTitle } from "@/lib/sports/names";

describe("teamsInTitle", () => {
  test.each([
    "Arsenal vs Chelsea",
    "Arsenal v Chelsea",
    "Arsenal @ Chelsea",
    "Arsenal at Chelsea",
    "Premier League: Arsenal vs Chelsea",
    "Premier League: Arsenal v Chelsea",
  ])("reads both teams, in the title's order, from %p", (title) => {
    expect(teamsInTitle(title)).toEqual(["Arsenal", "Chelsea"]);
  });

  test("a letter v inside a name does not split it", () => {
    expect(teamsInTitle("Villarreal v Valencia")).toEqual([
      "Villarreal",
      "Valencia",
    ]);
  });

  test.each(["Arsenal - Chelsea", "UFC 330 - Prelims"])(
    "a dash alone does not separate teams in %p",
    (title) => {
      expect(teamsInTitle(title)).toBeNull();
      expect(teamsInTitle(title, { dash: false })).toBeNull();
    },
  );

  test("a dash separates teams when asked to", () => {
    expect(teamsInTitle("Arsenal - Chelsea", { dash: true })).toEqual([
      "Arsenal",
      "Chelsea",
    ]);
    expect(
      teamsInTitle("Premier League: Arsenal - Chelsea", { dash: true }),
    ).toEqual(["Arsenal", "Chelsea"]);
  });

  test("a hyphen inside a name never separates teams", () => {
    expect(teamsInTitle("Paris Saint-Germain vs Marseille")).toEqual([
      "Paris Saint-Germain",
      "Marseille",
    ]);
    expect(
      teamsInTitle("Paris Saint-Germain - Marseille", { dash: true }),
    ).toEqual(["Paris Saint-Germain", "Marseille"]);
    expect(
      teamsInTitle("Paris Saint-Germain vs Marseille", { dash: true }),
    ).toEqual(["Paris Saint-Germain", "Marseille"]);
  });

  test.each(["", "UFC 330", "Abu Dhabi Grand Prix: Qualifying"])(
    "%p names no two teams",
    (title) => {
      expect(teamsInTitle(title)).toBeNull();
      expect(teamsInTitle(title, { dash: true })).toBeNull();
    },
  );
});
