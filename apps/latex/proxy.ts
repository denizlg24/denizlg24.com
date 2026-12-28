import { type NextRequest, NextResponse } from "next/server";

import { auth } from "@/lib/auth";
import { practiceSignIn } from "@/lib/config";

export function proxy(request: NextRequest) {
  return practiceSignIn() ? NextResponse.next() : auth.proxy(request);
}

export const config = {
  matcher: [
    "/",
    "/dashboard/:path*",
    "/doc/:path*",
    "/credits/:path*",
    "/api/:path*",
    "/auth/session",
  ],
};
