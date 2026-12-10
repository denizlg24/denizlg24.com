import { runnerTerminalRequestSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { readBody, withRunner } from "@/lib/sprints/http";
import { appendTerminalOutput } from "@/lib/sprints/terminal";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return withRunner(request, async () => {
    const { id } = await params;
    const input = await readBody(request, runnerTerminalRequestSchema);
    const { end } = await appendTerminalOutput(id, input);
    return NextResponse.json({ ok: true, end });
  });
}
