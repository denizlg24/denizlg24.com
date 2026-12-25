/**
 * The pages "1-3, 5" names, in order and without repeats, or null when it
 * names none or one the document lacks.
 */
export function parsePages(input: string, total: number): number[] | null {
  const pages = new Set<number>();
  for (const part of input.split(",")) {
    const text = part.trim();
    if (!text) continue;
    const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(text);
    if (!match) return null;
    const from = Number(match[1]);
    const to = Number(match[2] ?? match[1]);
    if (from < 1 || to < from || to > total) return null;
    for (let page = from; page <= to; page++) pages.add(page);
  }
  return pages.size > 0 ? [...pages].sort((a, b) => a - b) : null;
}

export function sheetCount(
  pages: number,
  copies: number,
  doubleSided: boolean,
): number {
  return (doubleSided ? Math.ceil(pages / 2) : pages) * copies;
}
