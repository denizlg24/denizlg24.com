import { describe, expect, it } from "bun:test";

import {
  applyCompletion,
  type Completion,
  type CompletionSources,
  metricInFocus,
  promqlCompletions,
  selectorPosition,
} from "./promql";

function sources(
  overrides: Partial<CompletionSources> = {},
): CompletionSources {
  return { metrics: [], labels: [], values: [], ...overrides };
}

function atEnd(
  text: string,
  overrides: Partial<CompletionSources> = {},
  limit?: number,
): Completion[] {
  return promqlCompletions(text, text.length, sources(overrides), limit);
}

function applied(text: string, completion: Completion | undefined) {
  if (!completion) throw new Error("expected a completion");
  return applyCompletion(text, completion);
}

describe("selectorPosition: label names", () => {
  it("reports the label word and the metric before the brace", () => {
    expect(selectorPosition("up{jo", 5)).toEqual({
      kind: "labelName",
      word: "jo",
      start: 3,
      metric: "up",
    });
  });

  it("reports an empty word right after the brace", () => {
    expect(selectorPosition("up{", 3)).toEqual({
      kind: "labelName",
      word: "",
      start: 3,
      metric: "up",
    });
  });

  it("reads the metric from a __name__ matcher", () => {
    const text = '{__name__="up", jo';
    expect(selectorPosition(text, text.length)).toEqual({
      kind: "labelName",
      word: "jo",
      start: 16,
      metric: "up",
    });
  });

  it("reports no metric for a bare selector", () => {
    expect(selectorPosition("{jo", 3)).toEqual({
      kind: "labelName",
      word: "jo",
      start: 1,
      metric: null,
    });
  });
});

describe("selectorPosition: label values", () => {
  it("reports the label, the word and a start just after the quote", () => {
    expect(selectorPosition('up{job="ap', 10)).toEqual({
      kind: "labelValue",
      label: "job",
      word: "ap",
      start: 8,
      metric: "up",
      siblings: [],
    });
  });

  it("lists complete earlier matchers as siblings", () => {
    const text = 'up{instance="h", env=~"p.*", job="';
    const position = selectorPosition(text, text.length);
    expect(position).toEqual({
      kind: "labelValue",
      label: "job",
      word: "",
      start: text.length,
      metric: "up",
      siblings: ['instance="h"', 'env=~"p.*"'],
    });
  });

  it("does not list matchers after the caret as siblings", () => {
    const position = selectorPosition('up{job="ap", env="x"}', 10);
    expect(position.kind).toBe("labelValue");
    if (position.kind !== "labelValue") return;
    expect(position.siblings).toEqual([]);
  });
});

describe("selectorPosition: grouping, duration and words", () => {
  it("reports a grouping inside by (", () => {
    expect(selectorPosition("sum by (jo", 10)).toEqual({
      kind: "grouping",
      word: "jo",
      start: 8,
    });
  });

  it("reports a grouping inside without(, on( and ignoring(", () => {
    for (const text of ["sum without(", "a / on(", "a / ignoring("]) {
      expect(selectorPosition(text, text.length)).toEqual({
        kind: "grouping",
        word: "",
        start: text.length,
      });
    }
  });

  it("reports a grouping after a closed expression", () => {
    const text = "sum(rate(x[5m])) by (inst";
    expect(selectorPosition(text, text.length)).toEqual({
      kind: "grouping",
      word: "inst",
      start: text.length - 4,
    });
  });

  it("reports a duration after an unclosed [", () => {
    expect(selectorPosition("rate(up[5", 9)).toEqual({
      kind: "duration",
      word: "5",
      start: 8,
    });
  });

  it("does not report a duration once the bracket is closed", () => {
    expect(selectorPosition("rate(up[5m])", 12).kind).not.toBe("duration");
  });

  it("reports a bare word", () => {
    expect(selectorPosition("ra", 2)).toEqual({
      kind: "word",
      word: "ra",
      start: 0,
      afterSelector: false,
    });
    expect(selectorPosition("sum(ra", 6)).toEqual({
      kind: "word",
      word: "ra",
      start: 4,
      afterSelector: false,
    });
  });

  it("marks the position right after a closing brace", () => {
    expect(selectorPosition('up{job="x"}', 11)).toEqual({
      kind: "word",
      word: "",
      start: 11,
      afterSelector: true,
    });
  });

  it("does not mark a later word as after the selector", () => {
    const text = 'up{a="b"} + ra';
    expect(selectorPosition(text, text.length)).toEqual({
      kind: "word",
      word: "ra",
      start: text.length - 2,
      afterSelector: false,
    });
  });
});

describe("promqlCompletions: label names", () => {
  it('inserts name=" for a label inside a selector', () => {
    const result = atEnd("up{jo", { labels: ["job", "instance"] });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      kind: "label",
      insert: 'job="',
      start: 3,
      end: 5,
    });
    expect(applied("up{jo", result[0])).toEqual({
      text: 'up{job="',
      caret: 8,
    });
  });

  it("lists every label except __name__ right after {", () => {
    const result = atEnd("up{", { labels: ["job", "__name__", "instance"] });
    expect(result.map((c) => c.insert).sort()).toEqual(['instance="', 'job="']);
  });

  it("inserts just the name when an operator already follows", () => {
    const text = 'up{jo="api"}';
    const result = promqlCompletions(text, 5, sources({ labels: ["job"] }));
    expect(result[0]?.insert).toBe("job");
    expect(applied(text, result[0]).text).toBe('up{job="api"}');
  });

  it("lists label names inside a grouping without an operator", () => {
    const result = atEnd("sum by (", { labels: ["job", "instance"] });
    expect(result.map((c) => c.label).sort()).toEqual(["instance", "job"]);
    for (const completion of result) {
      expect(completion.insert).not.toContain("=");
    }
  });
});

describe("promqlCompletions: label values", () => {
  it("inserts the value with a closing quote", () => {
    const result = atEnd('up{job="', { values: ["api", "web"] });
    expect(result.map((c) => c.insert).sort()).toEqual(['api"', 'web"']);
    const api = result.find((c) => c.insert === 'api"');
    expect(applied('up{job="', api)).toEqual({
      text: 'up{job="api"',
      caret: 12,
    });
  });

  it("escapes quotes and backslashes in values", () => {
    const result = atEnd('up{path="', { values: ['a"b\\c'] });
    expect(result[0]?.insert).toBe('a\\"b\\\\c"');
  });

  it("consumes an existing closing quote", () => {
    const text = 'up{job=""}';
    const result = promqlCompletions(text, 8, sources({ values: ["api"] }));
    expect(applied(text, result[0])).toEqual({
      text: 'up{job="api"}',
      caret: 12,
    });
  });

  it("ranks prefix matches first, then substring, shorter first, without exact matches", () => {
    const result = atEnd('up{job="a', { values: ["ba", "abc", "a", "ab"] });
    expect(result.map((c) => c.insert)).toEqual(['ab"', 'abc"', 'ba"']);
  });
});

describe("promqlCompletions: durations", () => {
  it("offers durations with the closing bracket after [", () => {
    const result = atEnd("rate(up[");
    const inserts = result.map((c) => c.insert);
    for (const duration of ["1m", "5m", "15m", "30m", "1h", "6h", "1d"]) {
      expect(inserts).toContain(`${duration}]`);
    }
    for (const completion of result) {
      expect(completion.kind).toBe("duration");
    }
  });

  it("ranks the prefix match before the substring match", () => {
    const result = atEnd("rate(up[5");
    expect(result.map((c) => c.insert)).toEqual(["5m]", "15m]"]);
    expect(applied("rate(up[5", result[0])).toEqual({
      text: "rate(up[5m]",
      caret: 11,
    });
  });
});

describe("promqlCompletions: bare words", () => {
  it("suggests matching metrics", () => {
    const result = atEnd("node_m", {
      metrics: ["node_memory_bytes", "up", "node_cpu_seconds_total"],
    });
    expect(result.map((c) => c.insert)).toEqual(["node_memory_bytes"]);
    expect(result[0]?.kind).toBe("metric");
  });

  it("ranks metrics by prefix, then substring, then length", () => {
    const result = atEnd("cp", {
      metrics: ["xcpu", "cpu_long_name", "cpu"],
    });
    expect(
      result.filter((c) => c.kind === "metric").map((c) => c.label),
    ).toEqual(["cpu", "cpu_long_name", "xcpu"]);
  });

  it("suggests functions with an opening parenthesis", () => {
    const result = atEnd("rat");
    const rate = result.find((c) => c.label === "rate");
    expect(rate?.insert).toBe("rate(");
    expect(rate?.kind).toBe("function");
  });

  it("suggests aggregations with an opening parenthesis", () => {
    expect(atEnd("su").find((c) => c.label === "sum")?.insert).toBe("sum(");
  });

  it("inserts a function name alone when ( already follows", () => {
    const text = "rat(";
    const result = promqlCompletions(text, 3, sources());
    const rate = result.find((c) => c.label === "rate");
    expect(rate?.insert).toBe("rate");
    expect(applied(text, rate).text).toBe("rate(");
  });

  it("suggests the by and without keywords", () => {
    expect(atEnd("sum(x) b").map((c) => c.insert)).toContain("by (");
    expect(atEnd("sum(x) with").map((c) => c.insert)).toContain("without (");
  });

  it("drops an exact match", () => {
    expect(atEnd("sum").map((c) => c.label)).not.toContain("sum");
    expect(
      atEnd("up", { metrics: ["up", "upstream"] })
        .filter((c) => c.kind === "metric")
        .map((c) => c.label),
    ).toEqual(["upstream"]);
  });

  it("returns at most 8 by default and honours a limit", () => {
    const metrics = Array.from({ length: 20 }, (_, i) => `m_${i}`);
    expect(atEnd("m_", { metrics })).toHaveLength(8);
    expect(atEnd("m_", { metrics }, 3)).toHaveLength(3);
  });

  it("returns nothing for an empty bare word", () => {
    expect(atEnd("", { metrics: ["up"] })).toEqual([]);
    expect(atEnd("sum(", { metrics: ["up"] })).toEqual([]);
    expect(atEnd('up{job="x"}', { metrics: ["up"] })).toEqual([]);
  });
});

describe("applyCompletion", () => {
  const base: Completion = {
    start: 1,
    end: 3,
    insert: "XYZ",
    label: "XYZ",
    kind: "metric",
  };

  it("replaces the range and puts the caret after the insert", () => {
    expect(applyCompletion("abcdef", base)).toEqual({
      text: "aXYZdef",
      caret: 4,
    });
  });

  it("puts the caret at the given cursor inside the insert", () => {
    expect(applyCompletion("abcdef", { ...base, cursor: 1 })).toEqual({
      text: "aXYZdef",
      caret: 2,
    });
  });

  it("inserts without removing when start equals end", () => {
    expect(applyCompletion("ab", { ...base, start: 2, end: 2 })).toEqual({
      text: "abXYZ",
      caret: 5,
    });
  });
});

describe("metricInFocus", () => {
  it("returns the selector's metric", () => {
    expect(metricInFocus("up{jo", 5, new Set(["up"]))).toBe("up");
  });

  it("returns the selector's metric even when it is not known", () => {
    expect(metricInFocus("foo{jo", 6, new Set())).toBe("foo");
  });

  it("reads the metric from a __name__ matcher", () => {
    const text = '{__name__="up", jo';
    expect(metricInFocus(text, text.length, new Set())).toBe("up");
  });

  it("falls back to the first known metric in the text", () => {
    const text = "sum(rate(http_requests_total[5m])) by (jo";
    expect(
      metricInFocus(text, text.length, new Set(["http_requests_total"])),
    ).toBe("http_requests_total");
  });

  it("takes the first metric by position, not by set order", () => {
    const text = "rate(a_total[5m]) / rate(b_total[5m])";
    expect(
      metricInFocus(text, text.length, new Set(["b_total", "a_total"])),
    ).toBe("a_total");
  });

  it("returns null when nothing known appears", () => {
    const text = "sum(rate(http_requests_total[5m])) by (jo";
    expect(metricInFocus(text, text.length, new Set())).toBeNull();
  });
});
