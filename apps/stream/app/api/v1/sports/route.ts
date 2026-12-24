import { NextResponse } from "next/server";

import { requireMember } from "@/lib/api";
import { sportsListing } from "@/lib/sports";

export async function GET(request: Request) {
  const caller = await requireMember(request);
  if (caller instanceof NextResponse) return caller;
  return NextResponse.json(await sportsListing());
}
