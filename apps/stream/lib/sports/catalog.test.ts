import { describe, expect, test } from "bun:test";

import { providerSport, seasonYears } from "@/lib/sports/catalog";

const at = (iso: string) => Date.parse(iso);

describe("providerSport", () => {
  test.each([
    ["soccer", "Soccer", "football"],
    ["football", "Football", "football"],
    ["football", "American Football", "american-football"],
    ["football", "Soccer", "football"],
    ["american-football", "American Football", "american-football"],
    ["nfl", "NFL", "american-football"],
    ["hockey", "Hockey", "ice-hockey"],
    ["motor-sports", "Motor Sports", "motorsport"],
    ["fight", "Fight", "fighting"],
    ["boxing", "Boxing", "fighting"],
    ["mma", "MMA", "fighting"],
    ["afl", "AFL", "aussie-rules"],
    ["rugby", "Rugby", "rugby"],
    ["basketball", "Basketball", "basketball"],
    ["baseball", "Baseball", "baseball"],
  ])("%p (%p) is %p", (sport, name, expected) => {
    expect(providerSport(sport, name).sport).toBe(expected);
  });

  test("the soccer tab keeps its existing URL slug", () => {
    expect(providerSport("football", "Soccer")).toEqual({
      sport: "football",
      label: "Soccer",
    });
  });

  test("an unknown sport keeps its own slug and the provider's name", () => {
    expect(providerSport("darts", "Darts")).toEqual({
      sport: "darts",
      label: "Darts",
    });
  });

  test("two unknown sports stay apart", () => {
    expect(providerSport("darts", "Darts").sport).not.toBe(
      providerSport("chess", "Chess").sport,
    );
  });
});

describe("seasonYears", () => {
  test("a split season over the new year is the one that started in summer", () => {
    expect(
      seasonYears("split", at("2026-12-01T00:00Z"), at("2027-01-31T00:00Z")),
    ).toEqual([2026]);
  });

  test("a calendar season over the new year needs both years", () => {
    expect(
      seasonYears("calendar", at("2026-12-01T00:00Z"), at("2027-01-31T00:00Z")),
    ).toEqual([2026, 2027]);
  });

  test("a spring day belongs to the split season of the year before", () => {
    const day = at("2027-03-10T12:00Z");
    expect(seasonYears("split", day, day)).toEqual([2026]);
    expect(seasonYears("calendar", day, day)).toEqual([2027]);
  });

  test("split seasons change over at midnight UTC on 1 July", () => {
    const before = at("2027-06-30T23:59:59.999Z");
    const after = at("2027-07-01T00:00:00.000Z");
    expect(seasonYears("split", before, before)).toEqual([2026]);
    expect(seasonYears("split", after, after)).toEqual([2027]);
  });

  test("a window over 1 July needs both split seasons and one calendar season", () => {
    const from = at("2027-06-20T00:00Z");
    const to = at("2027-07-10T00:00Z");
    expect(seasonYears("split", from, to)).toEqual([2026, 2027]);
    expect(seasonYears("calendar", from, to)).toEqual([2027]);
  });

  test("calendar seasons change over at midnight UTC on 1 January", () => {
    const before = at("2026-12-31T23:59:59.999Z");
    const after = at("2027-01-01T00:00:00.000Z");
    expect(seasonYears("calendar", before, before)).toEqual([2026]);
    expect(seasonYears("calendar", after, after)).toEqual([2027]);
  });

  test("a window longer than a year needs every season inside it", () => {
    const from = at("2025-02-01T00:00Z");
    const to = at("2027-02-01T00:00Z");
    expect(seasonYears("calendar", from, to)).toEqual([2025, 2026, 2027]);
    expect(seasonYears("split", from, to)).toEqual([2024, 2025, 2026]);
  });
});
