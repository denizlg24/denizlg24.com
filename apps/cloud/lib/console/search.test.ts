import { describe, expect, test } from "bun:test";

import { commandFilter, matchesQuery } from "./search";

describe("matchesQuery", () => {
  test("a single term matches a field containing it", () => {
    expect(matchesQuery("short", ["shortn-api", "Deniz.Web/sites"])).toBe(true);
  });

  test("matching is case-insensitive in both directions", () => {
    expect(matchesQuery("SHORTN", ["shortn-api"])).toBe(true);
    expect(matchesQuery("shortn", ["ShortN-API"])).toBe(true);
  });

  test("every term must appear", () => {
    expect(matchesQuery("shortn prod", ["shortn-api", "shortn-prod"])).toBe(
      true,
    );
    expect(matchesQuery("shortn staging", ["shortn-api", "shortn-prod"])).toBe(
      false,
    );
  });

  test("terms may be found in different fields", () => {
    expect(
      matchesQuery("api postgres", [
        "shortn-api",
        "Deniz.Data/postgresDatabases",
      ]),
    ).toBe(true);
  });

  test("runs of whitespace separate terms", () => {
    expect(matchesQuery("  shortn \t  api  ", ["shortn-api"])).toBe(true);
  });

  test("null and undefined fields are skipped", () => {
    expect(matchesQuery("api", [null, undefined, "shortn-api"])).toBe(true);
    expect(matchesQuery("api", [null, undefined])).toBe(false);
  });

  test("a term found nowhere fails", () => {
    expect(matchesQuery("redis", ["shortn-api"])).toBe(false);
  });

  test("an empty query matches everything", () => {
    expect(matchesQuery("", ["anything"])).toBe(true);
    expect(matchesQuery("   ", ["anything"])).toBe(true);
  });
});

describe("commandFilter", () => {
  test("a value starting with the search scores 1", () => {
    expect(commandFilter("mongo-db", "mongo")).toBe(1);
  });

  test("a match only in the middle scores 0.5", () => {
    expect(commandFilter("mongo-db", "db")).toBe(0.5);
  });

  test("no match scores 0", () => {
    expect(commandFilter("mongo-db", "redis")).toBe(0);
  });

  test("substring, not fuzzy: mongo never matches mg-consulting", () => {
    expect(commandFilter("mg-consulting", "mongo")).toBe(0);
  });

  test("keywords are searched instead of the value when present", () => {
    expect(commandFilter("item-42", "mongo", ["mongo-db", "prod"])).toBe(1);
    expect(commandFilter("item-42", "item", ["mongo-db", "prod"])).toBe(0);
  });

  test("a keyword that starts with the first term scores 1", () => {
    expect(commandFilter("item-42", "prod", ["mongo-db", "prod-cluster"])).toBe(
      1,
    );
  });

  test("keyword matches only in the middle score 0.5", () => {
    expect(commandFilter("item-42", "db", ["mongo-db", "prod"])).toBe(0.5);
  });

  test("every term must appear", () => {
    expect(commandFilter("item-42", "mongo prod", ["mongo-db", "prod"])).toBe(
      1,
    );
    expect(
      commandFilter("item-42", "mongo staging", ["mongo-db", "prod"]),
    ).toBe(0);
    expect(commandFilter("mongo-db", "mongo redis")).toBe(0);
  });

  test("only the first term decides between 1 and 0.5", () => {
    expect(commandFilter("item-42", "db mongo", ["mongo-db"])).toBe(0.5);
    expect(commandFilter("item-42", "mongo db", ["mongo-db"])).toBe(1);
  });
});
