import { findBills } from "@/lib/refresh";
import { Refusal, route } from "@/lib/session";

export const POST = route(async ({ member }) => {
  const found = await findBills(member);
  if (found === null) throw new Refusal(409, "still_syncing");
  return { found };
});
