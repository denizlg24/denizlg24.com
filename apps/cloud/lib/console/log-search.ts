import type { AnsiSegment } from "./ansi";

export interface LogMatch {
  /** Index into the searched list (not the line number). */
  row: number;
  start: number;
  end: number;
}

/** Above this many hits the search stops counting; the UI shows `N+`. */
export const MATCH_CAP = 10_000;

/**
 * Every case-insensitive, non-overlapping occurrence of `query` in `texts`,
 * in reading order, capped at `cap`. Leading and trailing whitespace in the
 * query is ignored; an empty query finds nothing.
 */
export function findMatches(
  texts: readonly string[],
  query: string,
  cap = MATCH_CAP,
): LogMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const matches: LogMatch[] = [];
  for (let row = 0; row < texts.length; row += 1) {
    const haystack = (texts[row] ?? "").toLowerCase();
    let from = haystack.indexOf(needle);
    while (from >= 0) {
      matches.push({ row, start: from, end: from + needle.length });
      if (matches.length >= cap) return matches;
      from = haystack.indexOf(needle, from + needle.length);
    }
  }
  return matches;
}

/** Steps through matches with wrap-around; -1 stays -1 when there are none. */
export function stepMatch(
  current: number,
  count: number,
  delta: 1 | -1,
): number {
  if (count === 0) return -1;
  if (current < 0) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/**
 * The match to land on when the result set changes: the first one at or after
 * `row`, else the first. -1 when there are none.
 */
export function nearestMatch(
  matches: readonly LogMatch[],
  row: number,
): number {
  if (matches.length === 0) return -1;
  const index = matches.findIndex((match) => match.row >= row);
  return index < 0 ? 0 : index;
}

export interface MarkedSegment extends AnsiSegment {
  /** Inside a match; `current` when inside the focused one. */
  mark: "none" | "match" | "current";
}

/**
 * Splits styled runs at match boundaries so a highlight can wrap exactly the
 * matched characters without losing the colour underneath. `ranges` are
 * `[start, end)` offsets into the line's text, sorted and non-overlapping.
 */
export function markSegments(
  segments: readonly AnsiSegment[],
  ranges: readonly { start: number; end: number; current: boolean }[],
): MarkedSegment[] {
  if (ranges.length === 0) {
    return segments.map((segment) => ({ ...segment, mark: "none" }));
  }
  const out: MarkedSegment[] = [];
  let offset = 0;
  for (const segment of segments) {
    const segmentEnd = offset + segment.text.length;
    let cursor = offset;
    for (const range of ranges) {
      if (range.end <= cursor || range.start >= segmentEnd) continue;
      const start = Math.max(range.start, cursor);
      const end = Math.min(range.end, segmentEnd);
      if (start > cursor) {
        out.push({
          ...segment,
          text: segment.text.slice(cursor - offset, start - offset),
          mark: "none",
        });
      }
      out.push({
        ...segment,
        text: segment.text.slice(start - offset, end - offset),
        mark: range.current ? "current" : "match",
      });
      cursor = end;
    }
    if (cursor < segmentEnd) {
      out.push({
        ...segment,
        text: segment.text.slice(cursor - offset),
        mark: "none",
      });
    }
    offset = segmentEnd;
  }
  return out;
}
