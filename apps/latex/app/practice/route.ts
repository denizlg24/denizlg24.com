import { type NextRequest, NextResponse } from "next/server";

import { practiceSignIn, publicUrl } from "@/lib/config";
import { PRACTICE_COOKIE, practiceToken } from "@/lib/practice";
import { saveName } from "@/lib/viewer";

/** Local only: /practice?as=Ada signs in as Ada, without the auth stack. */
export async function GET(request: NextRequest) {
  if (!practiceSignIn()) return new NextResponse(null, { status: 404 });
  const query = request.nextUrl.searchParams;
  if (query.has("out")) {
    const response = NextResponse.redirect(new URL("/", publicUrl()));
    response.cookies.delete(PRACTICE_COOKIE);
    return response;
  }
  const name = (query.get("as") ?? "Ada").slice(0, 40);
  const id = `practice-${name.toLowerCase()}`;
  await saveName(id, name);
  const wanted = query.get("returnTo") ?? "/dashboard";
  const response = NextResponse.redirect(
    new URL(/^\/(?![/\\])/.test(wanted) ? wanted : "/dashboard", publicUrl()),
  );
  response.cookies.set(PRACTICE_COOKIE, practiceToken(id), {
    httpOnly: true,
    sameSite: "lax",
  });
  return response;
}
