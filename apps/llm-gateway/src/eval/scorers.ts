import type { ChatMessage, Scorer } from "@repo/llm-core/contract";
import {
  asNumber,
  asObject,
  asString,
  type JsonValue,
  parseJson,
} from "../json";

export function scorerLabels(scorers: Scorer[]): string[] {
  const seen = new Map<string, number>();
  return scorers.map((scorer) => {
    const base =
      scorer.kind === "judge"
        ? `judge: ${scorer.criteria.slice(0, 40)}`
        : scorer.kind;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} #${count}`;
  });
}

function canonical(value: JsonValue): string {
  return JSON.stringify(value, (_key, item: JsonValue) => {
    const object = asObject(item);
    return object
      ? Object.fromEntries(
          Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item;
  });
}

const REGEX_LIMIT_MS = 1000;
const MATCHER = `const { pattern, text } = await Bun.stdin.json();
process.stdout.write(new RegExp(pattern).test(text) ? "1" : "0");`;

// A process, not a thread: a worker cannot be stopped inside a running match.
async function matches(pattern: string, text: string): Promise<boolean> {
  new RegExp(pattern);
  const child = Bun.spawn([process.execPath, "-e", MATCHER], {
    stdin: new TextEncoder().encode(JSON.stringify({ pattern, text })),
    stdout: "pipe",
    stderr: "ignore",
    env: {},
    timeout: REGEX_LIMIT_MS,
    killSignal: "SIGKILL",
  });
  const [result, code] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      child.signalCode
        ? `The regex did not finish within ${REGEX_LIMIT_MS} ms`
        : "The regex could not be run",
    );
  }
  return result === "1";
}

/** Every scorer but the judge, which needs a model. */
export async function score(
  scorer: Exclude<Scorer, { kind: "judge" }>,
  sample: { output: string; expected: string | null; latencyMs: number },
): Promise<number> {
  const output = sample.output.trim();
  const expected = sample.expected?.trim() ?? null;
  const fold = (text: string, ignoreCase: boolean) =>
    ignoreCase ? text.toLowerCase() : text;
  switch (scorer.kind) {
    case "exact":
      return expected !== null &&
        fold(output, scorer.ignoreCase) === fold(expected, scorer.ignoreCase)
        ? 1
        : 0;
    case "contains":
      return expected !== null &&
        fold(output, scorer.ignoreCase).includes(
          fold(expected, scorer.ignoreCase),
        )
        ? 1
        : 0;
    case "regex":
      return (await matches(scorer.pattern, sample.output)) ? 1 : 0;
    case "json_valid":
      return parseJson(output) === undefined ? 0 : 1;
    case "json_equals": {
      const got = parseJson(output);
      const want = parseJson(expected ?? "");
      return got !== undefined &&
        want !== undefined &&
        canonical(got) === canonical(want)
        ? 1
        : 0;
    }
    case "max_latency":
      return sample.latencyMs <= scorer.ms ? 1 : 0;
  }
}

export function judgeMessages(sample: {
  criteria: string;
  input: ChatMessage[];
  expected: string | null;
  output: string;
}): ChatMessage[] {
  const input = sample.input
    .map((message) => `${message.role}: ${message.content}`)
    .join("\n\n");
  return [
    {
      role: "system",
      content:
        'You grade a model\'s answer against the criteria. Reply with JSON only: {"score": <integer 0 to 10>, "reason": "<one or two sentences>"}.',
    },
    {
      role: "user",
      content: [
        `<criteria>\n${sample.criteria}\n</criteria>`,
        `<input>\n${input}\n</input>`,
        ...(sample.expected === null
          ? []
          : [`<expected>\n${sample.expected}\n</expected>`]),
        `<answer>\n${sample.output}\n</answer>`,
      ].join("\n\n"),
    },
  ];
}

export function parseVerdict(text: string): { score: number; reason: string } {
  const verdict = asObject(
    parseJson(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)),
  );
  const value = asNumber(verdict?.score);
  if (value === undefined) throw new Error("The judge gave no score");
  return {
    score: Math.min(10, Math.max(0, value)) / 10,
    reason: asString(verdict?.reason) ?? "",
  };
}
