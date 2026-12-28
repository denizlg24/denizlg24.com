import { type NextRequest, NextResponse } from "next/server";

import { auth, sessionCookieName } from "@/lib/auth";
import { practiceSignIn, publicUrl } from "@/lib/config";

/** A page would stream its shell before redirecting; this does it first. */
function isSignedOutPage(request: NextRequest): boolean {
  const { pathname } = request.nextUrl;
  return (
    request.method === "GET" &&
    pathname !== "/sign-in" &&
    !pathname.startsWith("/api/") &&
    !pathname.startsWith("/auth/") &&
    !request.headers.has("rsc") &&
    !request.cookies.has(sessionCookieName())
  );
}

export function proxy(request: NextRequest) {
  if (practiceSignIn() || request.headers.has("authorization")) {
    return NextResponse.next();
  }
  if (isSignedOutPage(request)) {
    return NextResponse.redirect(new URL("/sign-in", publicUrl()));
  }
  return auth.proxy(request);
}

export const config = {
  matcher: [
    "/((?!_next/|auth/|api/public/|healthz$|privacy$|terms$|android$|sw\\.js|icon|apple-icon|robots\\.txt|manifest\\.webmanifest).*)",
    "/auth/session",
  ],
};
