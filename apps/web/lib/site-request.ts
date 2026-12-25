import crypto from "node:crypto";
import { SITE_CLIENT_IP_HEADER, SITE_SECRET_HEADER } from "@repo/schemas/site";

/** True for the revalidation caller and for the public site's proxy. */
export function hasSiteSecret(headers: Headers): boolean {
  const expected = process.env.REVALIDATE_SECRET?.trim();
  const provided = headers.get(SITE_SECRET_HEADER)?.trim();
  if (!expected || !provided) return false;

  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return (
    expectedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  );
}

/**
 * The visitor a public form's rate limit counts. A request through the public
 * site reaches the edge from the site's own address, so its proxy names the
 * visitor instead, and is believed only with the shared secret.
 */
export function visitorAddress(headers: Headers): string {
  const forwarded = hasSiteSecret(headers)
    ? headers.get(SITE_CLIENT_IP_HEADER)
    : null;
  return (
    forwarded?.trim() ||
    headers.get("cf-connecting-ip")?.trim() ||
    headers.get("x-real-ip")?.trim() ||
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}
