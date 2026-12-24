import { NextResponse } from "next/server";

import { fail, requireMember } from "@/lib/api";
import { sportsWatch } from "@/lib/sports";

export async function GET(
  request: Request,
  { params }: RouteContext<"/api/v1/sports/[id]">,
) {
  const caller = await requireMember(request);
  if (caller instanceof NextResponse) return caller;
  const watch = await sportsWatch((await params).id);
  return watch ? NextResponse.json(watch) : fail(404, "event_not_found");
}
