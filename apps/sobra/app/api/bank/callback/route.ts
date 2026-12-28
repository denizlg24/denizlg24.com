import { type NextRequest, NextResponse } from "next/server";

import { dropLink, findLink } from "@/lib/bank/connect";
import { finishAndSync } from "@/lib/bank/finish";
import { publicUrl } from "@/lib/config";
import { attended, browserSubject } from "@/lib/session";

function toWeb(result: string) {
  return NextResponse.redirect(
    new URL(`/accounts?bank=${result}`, publicUrl()),
  );
}

/** Where the bank sends people once they have allowed access, or not. */
export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams;
  const state = query.get("state") ?? "";
  const code = query.get("code");
  const link = await findLink(state);
  if (!link) return toWeb("failed");
  // Finishing someone else's link would put this person's bank in their account.
  if ((await browserSubject()) !== link.subject) return toWeb("failed");
  if (!code) {
    await dropLink(link.stateHash);
    return toWeb("cancelled");
  }
  return toWeb(await finishAndSync(link, code, attended(request)));
}
