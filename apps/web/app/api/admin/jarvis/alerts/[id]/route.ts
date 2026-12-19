import { type NextRequest, NextResponse } from "next/server";
import { getJarvisAlert } from "@/lib/jarvis/alerts";
import { requireAdmin } from "@/lib/require-admin";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const { id } = await params;
  const alert = await getJarvisAlert(id);
  if (!alert) {
    return NextResponse.json({ error: "Alert not found" }, { status: 404 });
  }
  return NextResponse.json(alert);
}
