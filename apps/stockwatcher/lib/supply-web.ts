/** Pure helpers for supply-chain research: name matching and search results. */

const suffix =
  /\b(incorporated|inc|corporation|corp|company|co|ltd|limited|plc|holdings?|group|sa|ag|nv|se|lp|llc|the)\b\.?/g;
export const normalizeName = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, " and ")
    // Dotted abbreviations are one word: "N.V." is "nv", "S.A." is "sa".
    .replace(/\b(\p{L})\.(?=\p{L}\b)/gu, "$1")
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

/** Results from every search step, once per URL, and the errors searches returned. */
export function searchResults(steps: { content: readonly unknown[] }[]): {
  results: SearchResult[];
  errors: string[];
} {
  const seen = new Set<string>();
  const results: SearchResult[] = [];
  const errors: string[] = [];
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
      if (typeof output !== "object" || output === null) continue;
      if ("error" in output && typeof output.error === "string") {
        errors.push(output.error);
        continue;
      }
      if (!("results" in output) || !Array.isArray(output.results)) continue;
      for (const item of output.results as SearchResult[]) {
        if (!item?.url || seen.has(item.url)) continue;
        seen.add(item.url);
        results.push(item);
      }
    }
  return { results: results.slice(0, 48), errors };
}

/**
 * The text of a search result that names the counterparty: its full name,
 * suffixes dropped, at word boundaries, so "Acme Robotics" never matches a
 * result about Acme Foods and "LG Electronics" still matches. Long sentences
 * are cut around the name so the quote always contains it.
 */
export function evidence(result: SearchResult, counterparty: string) {
  const key = normalizeName(counterparty);
  if (!key) return null;
  const named = (text: string) =>
    ` ${normalizeName(text)} `.includes(` ${key} `);
  const text = `${result.title}. ${result.snippet}`.replace(/\s+/g, " ");
  if (!named(text)) return null;
  const sentence =
    text.split(/(?<=[.!?])\s+/).find((part) => named(part)) ?? text;
  if (sentence.length <= 320) return sentence;
  const [first] = counterparty.trim().split(/\s+/);
  const at = Math.max(
    0,
    sentence.toLowerCase().indexOf((first ?? "").toLowerCase()),
  );
  const begin = Math.max(0, Math.min(at - 120, sentence.length - 320));
  return `${begin > 0 ? "…" : ""}${sentence.slice(begin, begin + 320)}${begin + 320 < sentence.length ? "…" : ""}`;
}

const nameSuffixes = new Set([
  "INC",
  "INCORPORATED",
  "CORP",
  "CORPORATION",
  "CO",
  "COMPANY",
  "COS",
  "LTD",
  "LIMITED",
  "LLC",
  "LP",
  "LLP",
  "PLC",
  "NV",
  "SA",
  "AG",
  "SE",
  "HOLDINGS",
  "HOLDING",
  "GROUP",
  "THE",
  "DE",
  "DEL",
  "NEW",
  "CL",
  "CLASS",
  "A",
  "TRUST",
  "INTERNATIONAL",
  "INTL",
  "USA",
  "US",
  "AMERICA",
  "NORTH",
  "OF",
  "AND",
]);

/** A registrant name without case, punctuation, corporate suffixes or a leading "the". */
export function normaliseName(name: string): string {
  const words = name
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/\/[A-Z]{2}\/?$/, " ")
    .replace(/[^A-Z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  while (words.length > 1 && nameSuffixes.has(words.at(-1) ?? "")) words.pop();
  if (words[0] === "THE" && words.length > 1) words.shift();
  return words.join(" ");
}
