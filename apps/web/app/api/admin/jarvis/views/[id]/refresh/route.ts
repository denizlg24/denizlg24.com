import { type NextRequest, NextResponse } from "next/server";
import { refreshPinnedView } from "@/lib/jarvis/pinned";
import { requireAdmin } from "@/lib/require-admin";

export const maxDuration = 60;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const { id } = await params;
  try {
    const view = await refreshPinnedView(id, request.signal);
    if (!view) {
      return NextResponse.json({ error: "View not found" }, { status: 404 });
    }
    return NextResponse.json(view);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: `Could not re-compose the view: ${message.slice(0, 500)}` },
      { status: 502 },
    );
  }
}
