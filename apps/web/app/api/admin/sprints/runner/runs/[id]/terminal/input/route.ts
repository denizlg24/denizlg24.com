import { type NextRequest, NextResponse } from "next/server";
import { withRunner } from "@/lib/sprints/http";
import { pullTerminalInput } from "@/lib/sprints/terminal";

export const maxDuration = 30;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  return withRunner(request, async () => {
    const { id } = await params;
    return NextResponse.json(await pullTerminalInput(id, request.signal));
  });
}
