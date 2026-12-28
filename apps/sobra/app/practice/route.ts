import { type NextRequest, NextResponse } from "next/server";

import { practiceSignIn, publicUrl } from "@/lib/config";
import { createMember } from "@/lib/members";
import {
  PRACTICE_COOKIE,
  practiceSubject,
  practiceToken,
} from "@/lib/practice";

/** Local only: /practice?as=Ada signs in as Ada, and ?out signs out. */
export async function GET(request: NextRequest) {
  if (!practiceSignIn()) return new NextResponse(null, { status: 404 });
  const query = request.nextUrl.searchParams;
  const home = new URL("/", publicUrl());
  if (query.has("out")) {
    const response = NextResponse.redirect(new URL("/sign-in", home));
    response.cookies.delete(PRACTICE_COOKIE);
    return response;
  }
  const name = (query.get("as") ?? "Ada").trim().slice(0, 40) || "Ada";
  const subject = practiceSubject(name);
  await createMember({ subject, name });
  const response = NextResponse.redirect(home);
  response.cookies.set(PRACTICE_COOKIE, practiceToken(subject), {
    httpOnly: true,
    sameSite: "lax",
  });
  return response;
}
