import { datasetItemInputSchema } from "@repo/llm-core/contract";
import { z } from "zod";

export type ItemInput = z.infer<typeof datasetItemInputSchema>;

const text = z.string();
/** What an import line may leave out, and the two-field shape most sets have. */
const lineSchema = z.object({
  messages: datasetItemInputSchema.shape.messages.optional(),
  input: text.optional(),
  variables: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  expected: text.nullish(),
  output: text.nullish(),
});

export interface ParsedLine {
  line: number;
  item: ItemInput | null;
  issue: string | null;
}

function parseLine(source: string): { item: ItemInput } | { issue: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { issue: "Not JSON" };
  }
  const parsed = lineSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      issue: [issue?.path.join("."), issue?.message].filter(Boolean).join(": "),
    };
  }
  const { messages, input, variables, expected, output } = parsed.data;
  const turns =
    messages ??
    (input === undefined ? null : [{ role: "user" as const, content: input }]);
  if (!turns) return { issue: "No messages or input" };
  return {
    item: {
      messages: turns,
      variables: Object.fromEntries(
        Object.entries(variables ?? {}).map(([name, value]) => [
          name,
          String(value),
        ]),
      ),
      expected: expected ?? output ?? null,
    },
  };
}

export function parseLines(source: string): ParsedLine[] {
  return source.split("\n").flatMap((line, index) => {
    if (line.trim() === "") return [];
    const result = parseLine(line);
    return [
      {
        line: index + 1,
        item: "item" in result ? result.item : null,
        issue: "issue" in result ? result.issue : null,
      },
    ];
  });
}

const CHUNK_ITEMS = 500;
const CHUNK_CHARS = 1_500_000;

/** Chunks one server action takes: a count the action allows, a size its body does. */
export function chunksOf(items: readonly ItemInput[]): ItemInput[][] {
  const chunks: ItemInput[][] = [];
  let size = 0;
  for (const item of items) {
    const length = JSON.stringify(item).length;
    const last = chunks.at(-1);
    if (last && last.length < CHUNK_ITEMS && size + length <= CHUNK_CHARS) {
      last.push(item);
      size += length;
    } else {
      chunks.push([item]);
      size = length;
    }
  }
  return chunks;
}

/**
 * What is left of an import once some of its items are stored: their lines go,
 * the rest keep their order and are numbered again.
 */
export function withoutItems(
  source: string,
  lines: readonly ParsedLine[],
  stored: ReadonlySet<ItemInput>,
): { source: string; lines: ParsedLine[] } {
  const gone = new Set(
    lines.flatMap((entry) =>
      entry.item && stored.has(entry.item) ? [entry.line] : [],
    ),
  );
  const moved = new Map<number, number>();
  const kept = source.split("\n").filter((_text, index) => {
    if (gone.has(index + 1)) return false;
    moved.set(index + 1, moved.size + 1);
    return true;
  });
  return {
    source: kept.join("\n"),
    lines: lines.flatMap((entry) => {
      const line = moved.get(entry.line);
      return line === undefined ? [] : [{ ...entry, line }];
    }),
  };
}
