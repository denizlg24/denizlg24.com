import { type AnyColumn, type SQL, sql } from "drizzle-orm";

import { ValidationError } from "../errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Keyset cursor over (timestamp, id), newest first. A string timestamp is
 * kept verbatim, so a cursor can carry Postgres' microseconds that a Date
 * would round away.
 */
export function encodeTimeCursor(ts: Date | string, id: string): string {
  const iso = typeof ts === "string" ? ts : ts.toISOString();
  return Buffer.from(JSON.stringify([iso, id])).toString("base64url");
}

export function decodeTimeCursor(cursor: string): {
  ts: Date;
  iso: string;
  id: string;
} {
  try {
    const json: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (Array.isArray(json) && json.length === 2) {
      const [iso, id] = json;
      if (typeof iso === "string" && typeof id === "string" && UUID.test(id)) {
        const ts = new Date(iso);
        if (!Number.isNaN(ts.getTime())) return { ts, iso, id };
      }
    }
  } catch {
    // same refusal as a well-formed but wrong cursor
  }
  throw new ValidationError("Invalid cursor", "INVALID_CURSOR");
}

/** A timestamptz column as UTC ISO text with Postgres' full microseconds, for cursors. */
export function cursorTimestamp(column: AnyColumn): SQL<string> {
  return sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}
