import { type NextRequest, NextResponse } from "next/server";
import { deletePinnedView } from "@/lib/jarvis/pinned";
import { requireAdmin } from "@/lib/require-admin";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const { id } = await params;
  if (!(await deletePinnedView(id))) {
    return NextResponse.json({ error: "View not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
