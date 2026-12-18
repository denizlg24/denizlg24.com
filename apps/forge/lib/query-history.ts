export interface HistoryEntry {
  query: string;
  saved: boolean;
}

export const HISTORY_LIMIT = 20;

/**
 * `query` moved to the front (keeping its saved flag), saved entries first,
 * then recent ones, unsaved entries past `limit` dropped. Blank queries are
 * ignored; queries compare after trimming.
 */
export function pushHistory(
  entries: readonly HistoryEntry[],
  query: string,
  limit = HISTORY_LIMIT,
): HistoryEntry[] {
  const trimmed = query.trim();
  if (!trimmed) return [...entries];
  const existing = entries.find((entry) => entry.query === trimmed);
  const rest = entries.filter((entry) => entry.query !== trimmed);
  return ordered(
    [{ query: trimmed, saved: existing?.saved ?? false }, ...rest],
    limit,
  );
}

/** Flips one entry's saved flag; saved entries never age out. */
export function toggleSaved(
  entries: readonly HistoryEntry[],
  query: string,
  limit = HISTORY_LIMIT,
): HistoryEntry[] {
  return ordered(
    entries.map((entry) =>
      entry.query === query ? { ...entry, saved: !entry.saved } : entry,
    ),
    limit,
  );
}

export function removeEntry(
  entries: readonly HistoryEntry[],
  query: string,
): HistoryEntry[] {
  return entries.filter((entry) => entry.query !== query);
}

function ordered(entries: readonly HistoryEntry[], limit: number) {
  const saved = entries.filter((entry) => entry.saved);
  const recent = entries.filter((entry) => !entry.saved).slice(0, limit);
  return [...saved, ...recent];
}

/** Entries from stored JSON; anything malformed is skipped. Accepts plain strings too. */
export function parseHistory(raw: string | null): HistoryEntry[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: HistoryEntry[] = [];
  for (const item of parsed) {
    if (typeof item === "string" && item.trim()) {
      entries.push({ query: item.trim(), saved: false });
    } else if (
      typeof item === "object" &&
      item !== null &&
      "query" in item &&
      typeof item.query === "string" &&
      item.query.trim()
    ) {
      entries.push({
        query: item.query.trim(),
        saved: "saved" in item && item.saved === true,
      });
    }
  }
  return entries;
}

export function readHistory(key: string): HistoryEntry[] {
  try {
    return parseHistory(window.localStorage.getItem(key));
  } catch {
    return [];
  }
}

export function writeHistory(key: string, entries: readonly HistoryEntry[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(entries));
  } catch {}
}
