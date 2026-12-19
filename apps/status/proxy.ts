import { type NextRequest, NextResponse } from "next/server";

import { auth } from "@/lib/auth";

const LEGACY_VIEWS: Record<string, string> = {
  overview: "/admin",
  services: "/admin/services",
  sources: "/admin/sources",
  incidents: "/admin/incidents",
  backups: "/admin/backups",
  maintenance: "/admin/maintenance",
  audit: "/admin/audit",
};

/** The admin was one page of `?view=` tabs; old bookmarks land on the route. */
function legacyView(request: NextRequest): NextResponse | null {
  const { pathname, searchParams } = request.nextUrl;
  const view = searchParams.get("view");
  if (pathname !== "/admin" || !view) return null;
  const target = request.nextUrl.clone();
  target.search = "";
  if (view === "metrics") {
    const service = searchParams.get("service");
    target.pathname = service
      ? `/admin/services/${encodeURIComponent(service)}/metrics`
      : "/admin/services";
    for (const key of ["region", "range"]) {
      const value = searchParams.get(key);
      if (service && value) target.searchParams.set(key, value);
    }
  } else {
    target.pathname = LEGACY_VIEWS[view] ?? "/admin";
  }
  return NextResponse.redirect(target, 308);
}

export function proxy(request: NextRequest) {
  return legacyView(request) ?? auth.proxy(request);
}

export const config = {
  matcher: ["/admin", "/admin/:path*", "/api/admin/:path*", "/auth/session"],
};
