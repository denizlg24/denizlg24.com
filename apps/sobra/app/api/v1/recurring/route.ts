import { sobraRecurringInput } from "@repo/schemas/sobra";

import { addRecurring, listRecurring } from "@/lib/api/recurring";
import { settle } from "@/lib/refresh";
import { route } from "@/lib/session";

export const GET = route(({ member }) => listRecurring(member));

export const POST = route(async ({ member, body }) => {
  await addRecurring(member, await body(sobraRecurringInput));
  // Before answering: which bills are already paid comes from settling.
  await settle(member.subject);
  return listRecurring(member);
});
