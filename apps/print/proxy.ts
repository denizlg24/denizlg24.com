import { type NextRequest, NextResponse } from "next/server";

import { auth, sessionCookieName } from "@/lib/auth";
import { devSubject, publicUrl } from "@/lib/config";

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
  if (devSubject()) return NextResponse.next();
  if (isSignedOutPage(request)) {
    const { pathname, search } = request.nextUrl;
    const signIn = new URL("/sign-in", publicUrl());
    signIn.searchParams.set("returnTo", `${pathname}${search}`);
    return NextResponse.redirect(signIn);
  }
  return auth.proxy(request);
}

export const config = {
  matcher: [
    "/((?!_next/|auth/|healthz$|icon|apple-icon|robots\\.txt|manifest\\.webmanifest).*)",
    "/auth/session",
  ],
};
