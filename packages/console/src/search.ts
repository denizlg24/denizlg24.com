/** Case-insensitive match of every whitespace-separated term in any field. */
export function matchesQuery(
  query: string,
  fields: readonly (string | null | undefined)[],
): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = fields
    .filter((field): field is string => typeof field === "string")
    .join(" ")
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/**
 * cmdk's `filter`: substring, not fuzzy, so "mongo" never matches
 * "mg-consulting". Every term must appear in a keyword (or the value, when
 * there are no keywords). 0 hides the item; a field that starts with the
 * first term scores 1, a match only in the middle 0.5.
 */
export function commandFilter(
  value: string,
  search: string,
  keywords: readonly string[] = [],
): number {
  const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return 1;
  // Values are often ids (`/resourceGroups/…/providers/…`) that would match
  // "prod" everywhere; when keywords exist they are the searchable text.
  const fields = (keywords.length > 0 ? keywords : [value]).map((field) =>
    field.toLowerCase(),
  );
  const haystack = fields.join(" ");
  if (!terms.every((term) => haystack.includes(term))) return 0;
  const first = terms[0] ?? "";
  return fields.some((field) => field.startsWith(first)) ? 1 : 0.5;
}
