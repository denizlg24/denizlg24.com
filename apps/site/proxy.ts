import { type NextRequest, NextResponse } from "next/server";

/**
 * Cloudflare answers 403 to a request that already carries its own headers, and
 * the admin is behind Cloudflare too. The visitor's address moves to
 * `x-forwarded-for`, where the form routes look for it next.
 */
export function proxy(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  const visitor = headers.get("cf-connecting-ip")?.trim();
  for (const name of [...headers.keys()]) {
    if (name.startsWith("cf-") || name === "cdn-loop") headers.delete(name);
  }
  if (visitor) headers.set("x-forwarded-for", visitor);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/api/:path*", "/assets/:path*", "/:file([^/]+\\.png)"],
};
