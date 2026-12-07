import type { PropertyDiff } from "@repo/schemas/platform";

import { stableJson } from "./backfill-diff";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function walk(
  path: string,
  before: unknown,
  after: unknown,
  out: PropertyDiff[],
): void {
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    for (const key of keys.sort()) {
      const inBefore = key in before;
      const inAfter = key in after;
      const child = `${path}.${key}`;
      if (inBefore && inAfter) {
        walk(child, before[key], after[key], out);
      } else if (inAfter) {
        out.push({ path: child, kind: "add", after: after[key] });
      } else {
        out.push({ path: child, kind: "remove", before: before[key] });
      }
    }
    return;
  }
  if (stableJson(before) !== stableJson(after)) {
    out.push({
      path,
      kind: "change",
      before: before,
      after: after,
    });
  }
}

export interface DiffableState {
  properties: Record<string, unknown>;
  tags: Record<string, string>;
}

/**
 * Property-level differences between two states, ordered by path. Equality is
 * the same canonical comparison the backfill planner uses, so key order never
 * shows up as a change.
 */
export function diffStates(
  before: DiffableState,
  after: DiffableState,
): PropertyDiff[] {
  const out: PropertyDiff[] = [];
  walk("properties", before.properties, after.properties, out);
  walk("tags", before.tags, after.tags, out);
  return out;
}
