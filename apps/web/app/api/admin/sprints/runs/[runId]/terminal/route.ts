import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withSprints } from "@/lib/sprints/http";
import { SprintError } from "@/lib/sprints/service";
import { readTerminal } from "@/lib/sprints/terminal";

export const maxDuration = 30;

const querySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  wait: z.enum(["0", "1"]).default("0"),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
) {
  return withSprints(request, async () => {
    const { runId } = await params;
    const search = request.nextUrl.searchParams;
    const parsed = querySchema.safeParse({
      after: search.get("after") ?? undefined,
      wait: search.get("wait") ?? undefined,
    });
    if (!parsed.success) {
      throw new SprintError(400, "INVALID_INPUT", "Invalid query", {
        issues: parsed.error.issues.slice(0, 5),
      });
    }
    return NextResponse.json(
      await readTerminal(
        runId,
        parsed.data.after,
        parsed.data.wait === "1",
        request.signal,
      ),
    );
  });
}
