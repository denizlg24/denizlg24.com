/** Pure helpers for supply-chain research: name matching and search results. */

const suffix =
  /\b(incorporated|inc|corporation|corp|company|co|ltd|limited|plc|holdings?|group|sa|ag|nv|se|lp|llc|the)\b\.?/g;
export const normalizeName = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[.,'’()/-]/g, " ")
    .replace(suffix, " ")
    .replace(/\s+/g, " ")
    .trim();

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
  date?: string;
};

export function searchResults(
  steps: { content: readonly unknown[] }[],
): SearchResult[] {
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const step of steps)
    for (const part of step.content) {
      if (
        typeof part !== "object" ||
        part === null ||
        !("type" in part) ||
        part.type !== "tool-result" ||
        !("output" in part)
      )
        continue;
      const output = part.output;
      if (
        typeof output !== "object" ||
        output === null ||
        !("results" in output) ||
        !Array.isArray(output.results)
      )
        continue;
      for (const item of output.results as SearchResult[]) {
        if (!item?.url || seen.has(item.url)) continue;
        seen.add(item.url);
        out.push(item);
      }
    }
  return out.slice(0, 48);
}

/** The sentence of a search snippet that names the counterparty, or null. */
export function evidence(result: SearchResult, counterparty: string) {
  const [key] = normalizeName(counterparty).split(" ");
  if (!key || key.length < 3) return null;
  const text = `${result.title}. ${result.snippet}`.replace(/\s+/g, " ");
  if (!normalizeName(text).includes(key)) return null;
  const sentence = text
    .split(/(?<=[.!?])\s+/)
    .find((part) => normalizeName(part).includes(key));
  return (sentence ?? text).slice(0, 320);
}
