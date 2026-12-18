/**
 * Caret-aware completion for PromQL and LogQL selectors. One scanner reads the
 * text up to the caret and reports where the caret sits: inside a `{…}`
 * selector (naming a label or typing a quoted value), inside a `by (…)`
 * grouping, or on a bare word.
 */

export type SelectorPosition =
  | { kind: "labelName"; word: string; start: number; metric: string | null }
  | {
      kind: "labelValue";
      label: string;
      word: string;
      /** Just after the opening quote. */
      start: number;
      metric: string | null;
      /** The selector's other matchers, as `name op "value"` text. */
      siblings: string[];
    }
  | { kind: "grouping"; word: string; start: number }
  | { kind: "duration"; word: string; start: number }
  | { kind: "word"; word: string; start: number; afterSelector: boolean };

const IDENT_CHAR = /[A-Za-z0-9_:]/;
const GROUPING_WORDS = new Set([
  "by",
  "without",
  "on",
  "ignoring",
  "group_left",
  "group_right",
]);

/** The metric name a selector opening at `brace` belongs to, if any. */
function metricBefore(text: string, brace: number): string | null {
  const match = /([A-Za-z_:][A-Za-z0-9_:]*)\s*$/.exec(text.slice(0, brace));
  if (!match?.[1]) return null;
  return GROUPING_WORDS.has(match[1]) ? null : match[1];
}

function nameInside(body: string): string | null {
  return /__name__\s*=\s*"([^"]+)"/.exec(body)?.[1] ?? null;
}

/** Where the caret is, for completion. */
export function selectorPosition(
  text: string,
  caret: number,
): SelectorPosition {
  let brace = -1;
  let quote: string | null = null;
  let quoteAt = -1;
  let bracket = -1;
  const parens: boolean[] = [];
  for (let index = 0; index < caret; index += 1) {
    const char = text.charAt(index);
    if (quote) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      quoteAt = index;
    } else if (char === "{") brace = index;
    else if (char === "}") brace = -1;
    else if (char === "[") bracket = index;
    else if (char === "]") bracket = -1;
    else if (char === "(") {
      const before = /([A-Za-z_]+)\s*$/.exec(text.slice(0, index))?.[1];
      parens.push(before !== undefined && GROUPING_WORDS.has(before));
    } else if (char === ")") parens.pop();
  }

  if (brace >= 0) {
    const metric =
      metricBefore(text, brace) ?? nameInside(text.slice(brace + 1, caret));
    if (quote !== null) {
      const head = text.slice(brace + 1, quoteAt);
      const label =
        /([A-Za-z_][A-Za-z0-9_]*)\s*(?:=~|!~|!=|=)\s*$/.exec(head)?.[1] ?? "";
      const lastComma = head.lastIndexOf(",");
      const siblings = (lastComma >= 0 ? head.slice(0, lastComma) : "")
        .split(",")
        .map((part) => part.trim())
        .filter((part) => /^[A-Za-z_]\w*\s*(=~|!~|!=|=)\s*".*"$/.test(part));
      return {
        kind: "labelValue",
        label,
        word: text.slice(quoteAt + 1, caret),
        start: quoteAt + 1,
        metric,
        siblings,
      };
    }
    const segmentStart = Math.max(text.lastIndexOf(",", caret - 1), brace) + 1;
    const segment = text.slice(segmentStart, caret);
    const fragment = /^\s*([A-Za-z_][A-Za-z0-9_]*)?$/.exec(segment);
    if (fragment) {
      const word = fragment[1] ?? "";
      return { kind: "labelName", word, start: caret - word.length, metric };
    }
    return { kind: "word", word: "", start: caret, afterSelector: false };
  }

  if (quote !== null) {
    return { kind: "word", word: "", start: caret, afterSelector: false };
  }

  if (bracket >= 0) {
    const word = text.slice(bracket + 1, caret);
    if (/^[0-9a-z]*$/.test(word)) {
      return { kind: "duration", word, start: bracket + 1 };
    }
  }

  let start = caret;
  while (start > 0 && IDENT_CHAR.test(text.charAt(start - 1))) start -= 1;
  const word = text.slice(start, caret);
  if (parens.at(-1) === true) {
    const segment = text.slice(
      Math.max(
        text.lastIndexOf(",", caret - 1),
        text.lastIndexOf("(", caret - 1),
      ) + 1,
      caret,
    );
    if (/^\s*[A-Za-z_]*$/.test(segment)) {
      return { kind: "grouping", word, start };
    }
  }
  const afterSelector = /\}\s*$/.test(text.slice(0, start));
  return { kind: "word", word, start, afterSelector };
}

export interface Completion {
  /** Replaces `text.slice(start, end)`. */
  start: number;
  end: number;
  insert: string;
  /** Where the caret lands inside `insert`; its end when omitted. */
  cursor?: number;
  label: string;
  kind: "metric" | "function" | "label" | "value" | "keyword" | "duration";
  detail?: string;
}

export function applyCompletion(
  text: string,
  completion: Completion,
): { text: string; caret: number } {
  const next = `${text.slice(0, completion.start)}${completion.insert}${text.slice(completion.end)}`;
  return {
    text: next,
    caret: completion.start + (completion.cursor ?? completion.insert.length),
  };
}

const FUNCTIONS: readonly [string, string][] = [
  ["rate", "range"],
  ["irate", "range"],
  ["increase", "range"],
  ["delta", "range"],
  ["idelta", "range"],
  ["deriv", "range"],
  ["predict_linear", "range, seconds"],
  ["avg_over_time", "range"],
  ["min_over_time", "range"],
  ["max_over_time", "range"],
  ["sum_over_time", "range"],
  ["count_over_time", "range"],
  ["last_over_time", "range"],
  ["quantile_over_time", "φ, range"],
  ["stddev_over_time", "range"],
  ["present_over_time", "range"],
  ["absent_over_time", "range"],
  ["changes", "range"],
  ["resets", "range"],
  ["histogram_quantile", "φ, buckets"],
  ["absent", "vector"],
  ["abs", "vector"],
  ["ceil", "vector"],
  ["floor", "vector"],
  ["round", "vector"],
  ["clamp", "vector, min, max"],
  ["clamp_min", "vector, min"],
  ["clamp_max", "vector, max"],
  ["label_replace", "vector, dst, repl, src, regex"],
  ["label_join", "vector, dst, sep, src…"],
  ["sort", "vector"],
  ["sort_desc", "vector"],
  ["scalar", "vector"],
  ["vector", "scalar"],
  ["timestamp", "vector"],
  ["time", ""],
  ["sqrt", "vector"],
  ["exp", "vector"],
  ["ln", "vector"],
  ["log2", "vector"],
  ["log10", "vector"],
];

const AGGREGATIONS: readonly [string, string][] = [
  ["sum", "aggregation"],
  ["avg", "aggregation"],
  ["min", "aggregation"],
  ["max", "aggregation"],
  ["count", "aggregation"],
  ["topk", "k, vector"],
  ["bottomk", "k, vector"],
  ["quantile", "φ, vector"],
  ["count_values", "label, vector"],
  ["stddev", "aggregation"],
  ["stdvar", "aggregation"],
  ["group", "aggregation"],
];

const KEYWORDS = [
  "by",
  "without",
  "on",
  "ignoring",
  "group_left",
  "group_right",
  "offset",
  "bool",
  "and",
  "or",
  "unless",
];

export const DURATIONS = ["1m", "5m", "15m", "30m", "1h", "6h", "1d"] as const;

export interface CompletionSources {
  metrics: readonly string[];
  /** Label names for the metric at the caret (or every label). */
  labels: readonly string[];
  /** Values of the label at the caret. */
  values: readonly string[];
}

function escapeValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/** Prefix matches first, then substring, then shorter labels; exact matches dropped. */
export function rank<T extends { label: string }>(
  pools: readonly (readonly T[])[],
  word: string,
  limit: number,
  keepExact = false,
): T[] {
  const needle = word.toLowerCase();
  const seen = new Set<string>();
  const ranked: { item: T; score: number }[] = [];
  pools.forEach((pool, poolIndex) => {
    for (const item of pool) {
      const label = item.label.toLowerCase();
      if (needle && label === needle && !keepExact) continue;
      const prefix = label.startsWith(needle);
      if (!prefix && !label.includes(needle)) continue;
      if (seen.has(item.label)) continue;
      seen.add(item.label);
      ranked.push({
        item,
        score: (prefix ? 0 : 1_000) + poolIndex * 100 + label.length / 1_000,
      });
    }
  });
  return ranked
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}

/**
 * Completions for the caret, best first. Inside a selector: label names (an
 * empty word lists them all), then quoted values. In `by (…)`: label names.
 * After `[`: durations. On a bare word of at least one character: metrics,
 * aggregations, functions and keywords.
 */
export function promqlCompletions(
  text: string,
  caret: number,
  sources: CompletionSources,
  limit = 8,
): Completion[] {
  const position = selectorPosition(text, caret);
  const after = text.charAt(caret);
  switch (position.kind) {
    case "labelName": {
      const operatorFollows = /^\s*(=~|!~|!=|=)/.test(text.slice(caret));
      return rank(
        [
          sources.labels
            .filter((name) => name !== "__name__")
            .map(
              (name): Completion => ({
                start: position.start,
                end: caret,
                insert: operatorFollows ? name : `${name}="`,
                label: name,
                kind: "label",
                detail: position.metric ?? undefined,
              }),
            ),
        ],
        position.word,
        limit,
      );
    }
    case "labelValue": {
      const closes = after === '"';
      return rank(
        [
          sources.values.map(
            (value): Completion => ({
              start: position.start,
              end: closes ? caret + 1 : caret,
              insert: `${escapeValue(value)}"`,
              label: value,
              kind: "value",
              detail: position.label,
            }),
          ),
        ],
        position.word,
        limit,
      );
    }
    case "grouping":
      return rank(
        [
          sources.labels
            .filter((name) => name !== "__name__")
            .map(
              (name): Completion => ({
                start: position.start,
                end: caret,
                insert: name,
                label: name,
                kind: "label",
              }),
            ),
        ],
        position.word,
        limit,
      );
    case "duration":
      return rank(
        [
          DURATIONS.map(
            (duration): Completion => ({
              start: position.start,
              end: after === "]" ? caret + 1 : caret,
              insert: `${duration}]`,
              label: duration,
              kind: "duration",
            }),
          ),
        ],
        position.word,
        limit,
        true,
      );
    case "word": {
      if (position.word.length === 0) return [];
      const call = (name: string, detail: string, kind: Completion["kind"]) =>
        ({
          start: position.start,
          end: caret,
          insert: after === "(" ? name : `${name}(`,
          label: name,
          kind,
          detail,
        }) satisfies Completion;
      return rank(
        [
          sources.metrics.map(
            (name): Completion => ({
              start: position.start,
              end: caret,
              insert: name,
              label: name,
              kind: "metric",
            }),
          ),
          AGGREGATIONS.map(([name, detail]) => call(name, detail, "function")),
          FUNCTIONS.map(([name, detail]) => call(name, detail, "function")),
          KEYWORDS.map(
            (name): Completion => ({
              start: position.start,
              end: caret,
              insert: name === "by" || name === "without" ? `${name} (` : name,
              label: name,
              kind: "keyword",
            }),
          ),
        ],
        position.word,
        limit,
      );
    }
  }
}

/**
 * The metric the caret's grouping or selector most likely belongs to: the
 * selector's own metric, else the first known metric name in the text.
 */
export function metricInFocus(
  text: string,
  caret: number,
  metrics: ReadonlySet<string>,
): string | null {
  const position = selectorPosition(text, caret);
  if (
    (position.kind === "labelName" || position.kind === "labelValue") &&
    position.metric
  ) {
    return position.metric;
  }
  for (const match of text.matchAll(/[A-Za-z_:][A-Za-z0-9_:]*/g)) {
    if (metrics.has(match[0])) return match[0];
  }
  return null;
}
