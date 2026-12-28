import { z } from "zod";

import { practiceSignIn } from "@/lib/config";
import { practiceSubject, practiceToken } from "@/lib/practice";

const input = z.object({ name: z.string().trim().min(1).max(40) });

/** The phone app's practice sign-in. Exists under `next dev` only. */
export async function POST(request: Request) {
  if (!practiceSignIn()) return new Response(null, { status: 404 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  return Response.json({
    token: practiceToken(practiceSubject(parsed.data.name)),
  });
}
