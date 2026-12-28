import { sobraConnectInput } from "@repo/schemas/sobra";

import { startLink } from "@/lib/bank/connect";
import { banksConfigured } from "@/lib/bank/enable-banking";
import { Refusal, route } from "@/lib/session";

/** Renewing is connecting again: the accounts are recognised on the way back. */
export const POST = route(async ({ member, body }) => {
  if (!banksConfigured()) throw new Refusal(503, "banks_not_configured");
  const url = await startLink(member.subject, await body(sobraConnectInput));
  if (!url) throw new Refusal(404, "unknown_bank");
  return { url };
});
