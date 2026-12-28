import type { LocalModelsResponse } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { listLocalModels } from "@/lib/llm-service";
import { requireAdmin } from "@/lib/require-admin";

export async function GET(request: NextRequest) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  try {
    const body: LocalModelsResponse = { models: await listLocalModels() };
    return NextResponse.json(body, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    console.error("Local model listing error:", error);
    return NextResponse.json(
      { error: "Local models are unavailable" },
      { status: 503 },
    );
  }
}
