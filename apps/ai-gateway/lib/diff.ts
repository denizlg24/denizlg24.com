export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
  /** Line numbers in the old and the new text. */
  from: number | null;
  to: number | null;
}

const MAX_CELLS = 4_000_000;

/** A line diff by longest common subsequence, after trimming the shared ends. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const lines: DiffLine[] = [];
  const same = (i: number, j: number) =>
    lines.push({ kind: "same", text: a[i] ?? "", from: i + 1, to: j + 1 });
  const removed = (i: number) =>
    lines.push({ kind: "removed", text: a[i] ?? "", from: i + 1, to: null });
  const added = (j: number) =>
    lines.push({ kind: "added", text: b[j] ?? "", from: null, to: j + 1 });

  for (let i = 0; i < start; i++) same(i, i);
  const rows = endA - start;
  const columns = endB - start;
  if (rows * columns > MAX_CELLS) {
    for (let i = start; i < endA; i++) removed(i);
    for (let j = start; j < endB; j++) added(j);
  } else {
    const width = columns + 1;
    const table = new Uint32Array((rows + 1) * width);
    const cell = (i: number, j: number) => table[i * width + j] ?? 0;
    for (let i = rows - 1; i >= 0; i--)
      for (let j = columns - 1; j >= 0; j--)
        table[i * width + j] =
          a[start + i] === b[start + j]
            ? cell(i + 1, j + 1) + 1
            : Math.max(cell(i + 1, j), cell(i, j + 1));
    let i = 0;
    let j = 0;
    while (i < rows && j < columns) {
      if (a[start + i] === b[start + j]) same(start + i++, start + j++);
      else if (cell(i + 1, j) >= cell(i, j + 1)) removed(start + i++);
      else added(start + j++);
    }
    while (i < rows) removed(start + i++);
    while (j < columns) added(start + j++);
  }
  for (let i = endA; i < a.length; i++) same(i, endB + (i - endA));
  return lines;
}

/** Changed lines with a little context; a gap is null. */
export function hunks(
  lines: readonly DiffLine[],
  context = 3,
): (DiffLine | null)[] {
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let at = index - context; at <= index + context; at++) keep.add(at);
  });
  const result: (DiffLine | null)[] = [];
  let skipped = false;
  lines.forEach((line, index) => {
    if (keep.has(index)) {
      if (skipped) result.push(null);
      skipped = false;
      result.push(line);
    } else skipped = true;
  });
  if (skipped && result.length > 0) result.push(null);
  return result;
}

/** JSON with its keys in order: jsonb and a form do not agree on one. */
export function stableJson(value: object): string {
  return JSON.stringify(
    value,
    (_key, entry: unknown) =>
      entry !== null && typeof entry === "object" && !Array.isArray(entry)
        ? Object.fromEntries(
            Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)),
          )
        : entry,
    2,
  );
}

/** Messages as readable text, so a prompt diff is a text diff. */
export function promptText(version: {
  messages: readonly { role: string; content: string }[];
  params: object;
  modelId: string | null;
}): string {
  return [
    ...version.messages.map(
      (message) => `# ${message.role}\n${message.content}\n`,
    ),
    `# model\n${version.modelId ?? "—"}\n`,
    `# params\n${stableJson(version.params)}`,
  ].join("\n");
}
