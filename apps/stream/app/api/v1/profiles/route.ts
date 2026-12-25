import { profileInputSchema } from "@repo/schemas/stream";
import { NextResponse } from "next/server";

import { parseBody, requireMember } from "@/lib/api";
import { createProfile, listProfiles } from "@/lib/members";

export async function GET(request: Request) {
  const caller = await requireMember(request);
  if (caller instanceof NextResponse) return caller;
  return NextResponse.json({ profiles: await listProfiles(caller.subject) });
}

export async function POST(request: Request) {
  const caller = await requireMember(request);
  if (caller instanceof NextResponse) return caller;
  const input = await parseBody(request, profileInputSchema);
  if (input instanceof NextResponse) return input;
  return NextResponse.json(await createProfile(caller.subject, input), {
    status: 201,
  });
}
