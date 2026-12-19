import { type Completion, rank, selectorPosition } from "./promql";

const STAGES: readonly { insert: string; cursor?: number; detail: string }[] = [
  { insert: '|= ""', cursor: 4, detail: "contains" },
  { insert: '!= ""', cursor: 4, detail: "excludes" },
  { insert: '|~ ""', cursor: 4, detail: "matches regex" },
  { insert: '!~ ""', cursor: 4, detail: "excludes regex" },
  { insert: "| json", detail: "parse JSON" },
  { insert: "| logfmt", detail: "parse logfmt" },
  { insert: '| pattern ""', cursor: 11, detail: "parse pattern" },
  { insert: '| line_format ""', cursor: 15, detail: "rewrite line" },
  { insert: '| level="error"', detail: "after a parser" },
];

export interface LogCompletionSources {
  labels: readonly string[];
  values: readonly string[];
}

/**
 * Completions for a LogQL editor: label names and values inside the stream
 * selector, and pipeline stages after it (all of them right after `}`, else
 * those starting with the `|`/`!` fragment at the caret).
 */
export function logqlCompletions(
  text: string,
  caret: number,
  sources: LogCompletionSources,
  limit = 8,
): Completion[] {
  const position = selectorPosition(text, caret);
  const after = text.charAt(caret);
  if (position.kind === "labelName") {
    const operatorFollows = /^\s*(=~|!~|!=|=)/.test(text.slice(caret));
    return rank(
      [
        sources.labels
          .filter((name) => !name.startsWith("__"))
          .map(
            (name): Completion => ({
              start: position.start,
              end: caret,
              insert: operatorFollows ? name : `${name}="`,
              label: name,
              kind: "label",
            }),
          ),
      ],
      position.word,
      limit,
    );
  }
  if (position.kind === "labelValue") {
    return rank(
      [
        sources.values.map(
          (value): Completion => ({
            start: position.start,
            end: after === '"' ? caret + 1 : caret,
            insert: `${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`,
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
  if (position.kind !== "word") return [];
  const before = text.slice(0, caret);
  const fragment = /([|!][=~]?|\|\s*[a-z_]*)$/.exec(before);
  const bare = /\}\s*$/.test(before) || /"\s+$/.test(before);
  if (!fragment && !bare) return [];
  const start = fragment ? caret - fragment[0].length : caret;
  const word = fragment?.[0].replace(/\s+/g, " ") ?? "";
  return rank(
    [
      STAGES.map(
        (stage): Completion => ({
          start,
          end: caret,
          insert: stage.insert,
          cursor: stage.cursor,
          label: stage.insert,
          kind: "keyword",
          detail: stage.detail,
        }),
      ),
    ],
    word,
    Math.max(limit, STAGES.length),
    true,
  );
}

/** The stream selector of a LogQL query (`{…}`), for label-value lookups. */
export function streamSelector(query: string): string | null {
  const match = /\{[^{}]*\}/.exec(query);
  return match ? match[0] : null;
}

/** `{a="1", b="2"}` with `name="value"` added, replacing an equality on the same name. */
export function withStreamMatcher(
  query: string,
  name: string,
  value: string,
): string {
  const matcher = `${name}="${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const selector = streamSelector(query);
  if (!selector) return `{${matcher}}`;
  const parts = splitMatchers(selector.slice(1, -1)).filter(
    (part) => !new RegExp(`^${name}\\s*=\\s*"`).test(part),
  );
  return query.replace(selector, () => `{${[...parts, matcher].join(", ")}}`);
}

/** A selector body split on the commas between matchers, not those inside quotes. */
export function splitMatchers(body: string): string[] {
  const parts: string[] = [];
  let quote = false;
  let current = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body.charAt(index);
    if (quote && char === "\\") {
      current += char + body.charAt(index + 1);
      index += 1;
      continue;
    }
    if (char === '"') quote = !quote;
    if (char === "," && !quote) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}
