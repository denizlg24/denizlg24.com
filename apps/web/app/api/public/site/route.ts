import { NextResponse } from "next/server";
import { getSiteContent } from "@/lib/site-content";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getSiteContent(), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    console.error("Failed to read the public site's content", error);
    return NextResponse.json(
      { error: "Failed to read content" },
      { status: 500 },
    );
  }
}
