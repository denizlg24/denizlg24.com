import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * The bearer the speech service presents when it asks web for a voice turn.
 * Web mints it into the session it opens and is the only party that checks
 * it, so it is a stateless HMAC: any replica verifies it, and it names the
 * one conversation it may speak for. Derived from the web client secret, so
 * rotating that secret also ends every open voice session.
 */

const TTL_MS = 75 * 60_000;

function key(): Buffer {
  const secret = process.env.WEB_OAUTH_CLIENT_SECRET;
  if (!secret) throw new Error("WEB_OAUTH_CLIENT_SECRET is required");
  return Buffer.from(
    hkdfSync("sha256", secret, "denizlg24", "jarvis-voice-turn", 32),
  );
}

function sign(payload: string): string {
  return createHmac("sha256", key()).update(payload).digest("base64url");
}

export function mintVoiceTurnToken(
  conversationId: string,
  now = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify({ c: conversationId, e: now + TTL_MS }),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** The conversation a valid, unexpired token speaks for; null otherwise. */
export function verifyVoiceTurnToken(
  token: string,
  now = Date.now(),
): string | null {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null;
  }
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (
      typeof claims === "object" &&
      claims !== null &&
      "c" in claims &&
      "e" in claims &&
      typeof claims.c === "string" &&
      typeof claims.e === "number" &&
      claims.e > now
    ) {
      return claims.c;
    }
  } catch {
    return null;
  }
  return null;
}
