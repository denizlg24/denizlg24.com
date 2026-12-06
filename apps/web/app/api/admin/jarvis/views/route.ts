import { jarvisPinViewRequestSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { listPinnedViews, pinView } from "@/lib/jarvis/pinned";
import { requireAdmin } from "@/lib/require-admin";

export async function GET(request: NextRequest) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  return NextResponse.json(await listPinnedViews());
}

export async function POST(request: NextRequest) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const parsed = jarvisPinViewRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid view" },
      { status: 400 },
    );
  }
  return NextResponse.json(await pinView(parsed.data.view));
}
