import type { PropertyDiff } from "@repo/schemas/platform";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** JSON with object keys sorted, so key order never reads as a change. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/**
 * The what-if's diff shape computed locally, for writes the API cannot plan
 * (vault and secret routes). Objects recurse into `path.key`; arrays and
 * scalars compare whole. `undefined` counts as absent.
 */
export function diffValues(
  before: unknown,
  after: unknown,
  path: string,
): PropertyDiff[] {
  if (before === undefined && after === undefined) return [];
  if (before === undefined) return [{ path, kind: "add", after }];
  if (after === undefined) return [{ path, kind: "remove", before }];
  if (isRecord(before) && isRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    return keys
      .sort()
      .flatMap((key) => diffValues(before[key], after[key], `${path}.${key}`));
  }
  return stableJson(before) === stableJson(after)
    ? []
    : [{ path, kind: "change", before, after }];
}

interface Writable {
  properties: unknown;
  tags: unknown;
}

/**
 * Paths that differ between the copy an edit was based on and the latest
 * read, for the "changed underneath" notice on an etag mismatch.
 */
export function changedPaths(base: Writable, latest: Writable): string[] {
  return [
    ...diffValues(base.properties, latest.properties, "properties"),
    ...diffValues(base.tags, latest.tags, "tags"),
  ].map((diff) => diff.path);
}

/** `properties.values.NODE_ENV.value` -> `values.NODE_ENV.value`. */
export function shortPath(path: string): string {
  return path.replace(/^properties\./, "");
}

/** A diff value as one short line: strings bare, everything else JSON. */
export function diffText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return stableJson(value);
}
