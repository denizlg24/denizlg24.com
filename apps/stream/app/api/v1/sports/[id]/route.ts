import { LIVE_EMBED_MIME_TYPE } from "@repo/schemas/stream/sports";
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
  if (!watch) return fail(404, "event_not_found");
  // Installed mobile and TV players consume media URLs through expo-video.
  return NextResponse.json({
    ...watch,
    streams: watch.streams.filter(
      ({ mimeType }) => mimeType !== LIVE_EMBED_MIME_TYPE,
    ),
  });
}
