import { ValidationError } from "../errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keyset cursor over (timestamp, id), newest first. */
export function encodeTimeCursor(ts: Date, id: string): string {
  return Buffer.from(JSON.stringify([ts.toISOString(), id])).toString(
    "base64url",
  );
}

export function decodeTimeCursor(cursor: string): { ts: Date; id: string } {
  try {
    const json: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (Array.isArray(json) && json.length === 2) {
      const [iso, id] = json;
      if (typeof iso === "string" && typeof id === "string" && UUID.test(id)) {
        const ts = new Date(iso);
        if (!Number.isNaN(ts.getTime())) return { ts, id };
      }
    }
  } catch {
    // same refusal as a well-formed but wrong cursor
  }
  throw new ValidationError("Invalid cursor", "INVALID_CURSOR");
}
