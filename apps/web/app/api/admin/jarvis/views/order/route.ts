import { jarvisReorderViewsRequestSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { reorderPinnedViews } from "@/lib/jarvis/pinned";
import { requireAdmin } from "@/lib/require-admin";

export async function PUT(request: NextRequest) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const parsed = jarvisReorderViewsRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid order" },
      { status: 400 },
    );
  }
  return NextResponse.json(await reorderPinnedViews(parsed.data.ids));
}
