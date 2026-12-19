import { describe, expect, it } from "bun:test";

import {
  type LogCompletionSources,
  logqlCompletions,
  splitMatchers,
  streamSelector,
  withStreamMatcher,
} from "./logql";
import { applyCompletion, type Completion } from "./promql";

function sources(
  overrides: Partial<LogCompletionSources> = {},
): LogCompletionSources {
  return { labels: [], values: [], ...overrides };
}

function atEnd(
  text: string,
  overrides: Partial<LogCompletionSources> = {},
): Completion[] {
  return logqlCompletions(text, text.length, sources(overrides));
}

function selectorBody(query: string): string[] {
  const selector = streamSelector(query);
  if (selector === null) throw new Error(`no selector in ${query}`);
  return splitMatchers(selector.slice(1, -1));
}

describe("logqlCompletions: selector", () => {
  it("lists label names except internal ones right after {", () => {
    const result = atEnd("{", {
      labels: ["job", "__stream_shard__", "app"],
    });
    expect(result.map((c) => c.insert).sort()).toEqual(['app="', 'job="']);
  });

  it("filters label names by the word", () => {
    const result = atEnd("{jo", { labels: ["job", "app"] });
    expect(result.map((c) => c.insert)).toEqual(['job="']);
  });

  it("inserts a quoted value with its closing quote", () => {
    const result = atEnd('{job="', { values: ["api"] });
    expect(result.map((c) => c.insert)).toEqual(['api"']);
    const first = result[0];
    if (!first) throw new Error("expected a completion");
    expect(applyCompletion('{job="', first).text).toBe('{job="api"');
  });
});

describe("logqlCompletions: pipeline stages", () => {
  it("lists all nine stages right after the selector", () => {
    expect(atEnd('{job="api"}')).toHaveLength(9);
  });

  it("lists all nine stages after a closing quote and whitespace", () => {
    expect(atEnd('{job="api"} |= "err" ')).toHaveLength(9);
  });

  it("filters stages by a | fragment", () => {
    const result = atEnd('{job="api"} |');
    expect(result.length).toBeGreaterThan(0);
    expect(result.length).toBeLessThan(9);
    for (const completion of result) {
      expect(completion.insert.startsWith("|")).toBe(true);
    }
  });

  it("filters stages by a ! fragment", () => {
    const result = atEnd('{job="api"} !');
    expect(result.length).toBeGreaterThan(0);
    expect(result.length).toBeLessThan(9);
    for (const completion of result) {
      expect(completion.insert.startsWith("!")).toBe(true);
    }
  });

  it("puts the caret between the quotes of a line filter", () => {
    const text = '{job="api"} ';
    const contains = atEnd(text).find((c) => c.insert.startsWith("|="));
    if (!contains) throw new Error("expected a |= stage");
    expect(contains.insert).toContain('""');
    const { text: next, caret } = applyCompletion(text, contains);
    expect(next[caret - 1]).toBe('"');
    expect(next[caret]).toBe('"');
  });

  it("returns nothing elsewhere", () => {
    expect(atEnd("foo", { labels: ["job"], values: ["api"] })).toEqual([]);
  });
});

describe("streamSelector", () => {
  it("returns the first selector", () => {
    expect(streamSelector('{job="api"} |= "x"')).toBe('{job="api"}');
    expect(streamSelector('sum(count_over_time({job="api"}[5m]))')).toBe(
      '{job="api"}',
    );
  });

  it("returns null without a selector", () => {
    expect(streamSelector('|= "x"')).toBeNull();
    expect(streamSelector("")).toBeNull();
  });
});

describe("withStreamMatcher", () => {
  it("adds a matcher to the selector", () => {
    expect(withStreamMatcher('{job="api"}', "app", "web")).toBe(
      '{job="api", app="web"}',
    );
  });

  it("replaces an equality on the same name", () => {
    const result = withStreamMatcher('{job="api", app="old"}', "app", "new");
    expect(selectorBody(result).sort()).toEqual(['app="new"', 'job="api"']);
  });

  it("keeps the pipeline", () => {
    const result = withStreamMatcher('{job="api"} |= "x" | json', "app", "web");
    expect(result.endsWith(' |= "x" | json')).toBe(true);
    expect(selectorBody(result).sort()).toEqual(['app="web"', 'job="api"']);
  });

  it("keeps matchers with commas inside their quotes", () => {
    const result = withStreamMatcher(
      '{msg=~"a,b", job="api"} | json',
      "app",
      "w",
    );
    expect(selectorBody(result).sort()).toEqual([
      'app="w"',
      'job="api"',
      'msg=~"a,b"',
    ]);
    expect(result.endsWith(" | json")).toBe(true);
  });

  it("builds a selector when there is none", () => {
    expect(withStreamMatcher("", "app", "web")).toBe('{app="web"}');
  });

  it("inserts $& in the value literally", () => {
    const result = withStreamMatcher('{job="api"}', "app", "a$&b");
    expect(selectorBody(result).sort()).toEqual(['app="a$&b"', 'job="api"']);
  });

  it("inserts $& literally when replacing", () => {
    const result = withStreamMatcher('{app="old"}', "app", "x$&y");
    expect(result).toBe('{app="x$&y"}');
  });
});

describe("splitMatchers", () => {
  it("splits on commas outside quotes, trimmed, without empty parts", () => {
    expect(splitMatchers(' job="api", msg=~"a,b" ,, env!="x" ')).toEqual([
      'job="api"',
      'msg=~"a,b"',
      'env!="x"',
    ]);
  });

  it("returns nothing for an empty body", () => {
    expect(splitMatchers("")).toEqual([]);
    expect(splitMatchers(" , ")).toEqual([]);
  });

  it("keeps an escaped quote inside the value", () => {
    expect(splitMatchers('a="x\\",y", b="2"')).toEqual(['a="x\\",y"', 'b="2"']);
  });
});
