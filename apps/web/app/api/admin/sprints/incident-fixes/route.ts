import { queueIncidentFixSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { readBody, withSprints } from "@/lib/sprints/http";
import { getIncidentFix, queueIncidentFix } from "@/lib/sprints/incident-fix";

export async function GET(request: NextRequest) {
  return withSprints(request, async () =>
    NextResponse.json({
      fix: await getIncidentFix(
        request.nextUrl.searchParams.get("incidentId") ?? "",
      ),
    }),
  );
}

export async function POST(request: NextRequest) {
  return withSprints(request, async () => {
    const input = await readBody(request, queueIncidentFixSchema);
    return NextResponse.json({ fix: await queueIncidentFix(input) });
  });
}
