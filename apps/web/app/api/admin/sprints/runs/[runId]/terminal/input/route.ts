import { terminalInputEventSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { readBody, withSprints } from "@/lib/sprints/http";
import { enqueueTerminalInput } from "@/lib/sprints/terminal";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
) {
  return withSprints(request, async () => {
    const { runId } = await params;
    const event = await readBody(request, terminalInputEventSchema);
    await enqueueTerminalInput(runId, event);
    return NextResponse.json({ ok: true });
  });
}
