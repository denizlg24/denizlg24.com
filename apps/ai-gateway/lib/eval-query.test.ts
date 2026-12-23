import { describe, expect, test } from "bun:test";
import {
  COMPARE_SHOWS,
  parseCompareQuery,
  parseResultQuery,
  RESULT_SHOWS,
} from "./eval-query";

const SCORES = ["exact", "judge-tone"];
const results = (query: string) =>
  parseResultQuery(new URLSearchParams(query), SCORES);
const compare = (query: string) =>
  parseCompareQuery(new URLSearchParams(query));

const BAD_PAGES = ["0", "-1", "-7", "abc", "", "NaN", "Infinity", "1.5", "2x"];

describe("the results query", () => {
  test("is empty without params", () => {
    const query = results("");
    expect(query.q).toBe("");
    expect(query.show).toEqual([]);
  });

  test("reads search, filters, page and sort together", () => {
    expect(results("q=refund+policy&show=low&show=error&page=3&sort=-time")) //
      .toEqual({
        q: "refund policy",
        show: ["low", "error"],
        page: 3,
        sort: { key: "time", desc: true },
      });
  });

  test("knows every filter", () => {
    for (const show of RESULT_SHOWS) {
      expect(results(`show=${show}`).show).toEqual([show]);
    }
  });

  test("drops unknown filters and keeps the known ones", () => {
    expect(results("show=bogus&show=good&show=worse").show).toEqual(["good"]);
    expect(results("show=constructor&show=").show).toEqual([]);
  });

  test("starts on page 0, and page=1 is the second", () => {
    expect(results("").page).toBe(0);
    expect(results("page=1").page).toBe(1);
  });

  test.each(BAD_PAGES)("drops page %p", (page) => {
    expect(results(`page=${page}`).page).toBe(results("").page);
  });

  test("sorts by item, time and each score, both ways", () => {
    for (const key of ["item", "time", ...SCORES]) {
      expect(results(`sort=${key}`).sort).toEqual({ key, desc: false });
      expect(results(`sort=-${key}`).sort).toEqual({ key, desc: true });
    }
  });

  test("treats an unknown sort like none", () => {
    const none = results("").sort;
    for (const sort of ["bogus", "-bogus", "-", "", "--time", "toString"]) {
      expect(results(`sort=${sort}`).sort).toEqual(none);
    }
  });

  test("does not sort by a score this run lacks", () => {
    const params = new URLSearchParams("sort=exact");
    expect(parseResultQuery(params, []).sort).toEqual(
      parseResultQuery(new URLSearchParams(), []).sort,
    );
  });

  test("survives repeated params with one usable value each", () => {
    const query = results(
      "q=a&q=b&page=2&page=x&sort=time&sort=bogus&show=low&show=low",
    );
    expect(typeof query.q).toBe("string");
    expect([2, results("").page]).toContain(query.page);
    expect(["item", "time", ...SCORES]).toContain(query.sort.key);
    expect([...new Set(query.show)]).toEqual(["low"]);
  });
});

describe("the compare query", () => {
  test("is empty without params", () => {
    expect(compare("")).toMatchObject({ q: "", show: [] });
  });

  test("reads search, filters and page", () => {
    expect(compare("q=x%26y&show=worse&show=differs&page=12")).toEqual({
      q: "x&y",
      show: ["worse", "differs"],
      page: 12,
    });
  });

  test("knows every filter and drops the results list's", () => {
    for (const show of COMPARE_SHOWS) {
      expect(compare(`show=${show}`).show).toEqual([show]);
    }
    expect(compare("show=low&show=better").show).toEqual(["better"]);
  });

  test("starts on page 0, and page=1 is the second", () => {
    expect(compare("").page).toBe(0);
    expect(compare("page=1").page).toBe(1);
  });

  test.each(BAD_PAGES)("drops page %p", (page) => {
    expect(compare(`page=${page}`).page).toBe(compare("").page);
  });
});
