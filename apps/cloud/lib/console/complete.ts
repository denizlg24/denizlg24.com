import type { Completion } from "./reference-complete";

export const WHOLE_COMPLETION_LIMIT = 8;

/**
 * Completion that replaces the whole field from a list of known values (tag
 * keys, tag values): case-insensitive prefix matches first, then substring
 * matches, each group in the given order. The value already typed in full is
 * not offered. Null when nothing matches.
 */
export function completeWhole(
  text: string,
  candidates: readonly { value: string; detail?: string }[],
  limit = WHOLE_COMPLETION_LIMIT,
): Completion | null {
  const needle = text.toLowerCase();
  const seen = new Set<string>();
  const unique = candidates.filter((candidate) => {
    if (seen.has(candidate.value) || candidate.value === text) return false;
    seen.add(candidate.value);
    return true;
  });
  const prefix = unique.filter((candidate) =>
    candidate.value.toLowerCase().startsWith(needle),
  );
  const inner = unique.filter(
    (candidate) =>
      !candidate.value.toLowerCase().startsWith(needle) &&
      candidate.value.toLowerCase().includes(needle),
  );
  const items = [...prefix, ...inner].slice(0, limit).map((candidate) => ({
    label: candidate.value,
    insert: candidate.value,
    detail: candidate.detail,
  }));
  return items.length === 0 ? null : { from: 0, to: text.length, items };
}

/** Every tag key in use and, per key, its values with how often each is used. */
export function tagVocabulary(
  tagSets: readonly Readonly<Record<string, string>>[],
): Map<string, Map<string, number>> {
  const vocabulary = new Map<string, Map<string, number>>();
  for (const tags of tagSets) {
    for (const [key, value] of Object.entries(tags)) {
      const values = vocabulary.get(key) ?? new Map<string, number>();
      values.set(value, (values.get(value) ?? 0) + 1);
      vocabulary.set(key, values);
    }
  }
  return vocabulary;
}
