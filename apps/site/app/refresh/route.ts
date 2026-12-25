import crypto from "node:crypto";
import { SITE_SECRET_HEADER } from "@repo/schemas/site";
import { revalidateTag } from "next/cache";
import { CONTENT_TAG } from "@/lib/content";

function authorized(headers: Headers): boolean {
  const expected = process.env.REVALIDATE_SECRET?.trim();
  const provided = headers.get(SITE_SECRET_HEADER)?.trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The admin calls this after publishing. */
export async function POST(request: Request) {
  if (!authorized(request.headers)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  revalidateTag(CONTENT_TAG, { expire: 0 });
  return Response.json({ refreshed: true });
}
