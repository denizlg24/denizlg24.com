export type JsonObjectParse =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

/** A filter or sort as the API takes it: one JSON object; blank reads as `{}`. */
export function parseMongoJson(text: string): JsonObjectParse {
  if (text.trim() === "") return { ok: true, value: {} };
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "Must be a JSON object" };
    }
    return { ok: true, value: Object.fromEntries(Object.entries(value)) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid JSON",
    };
  }
}

/** Top-level fields across the documents, most common first. */
export function mongoFields(
  documents: readonly Record<string, unknown>[],
  limit = 20,
): string[] {
  const counts = new Map<string, number>();
  for (const document of documents) {
    for (const key of Object.keys(document)) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key]) => key);
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * The value a field chip filters on. A sampled string, number or boolean is
 * matched exactly; ObjectIds and dates come back serialised as strings that
 * would never equal the stored value, so those (and objects, arrays, nulls)
 * filter on the field existing instead.
 */
export function chipFilterValue(sample: unknown): unknown {
  if (typeof sample === "number" || typeof sample === "boolean") return sample;
  if (
    typeof sample === "string" &&
    !OBJECT_ID.test(sample) &&
    !ISO_DATE.test(sample)
  ) {
    return sample;
  }
  return { $exists: true };
}
