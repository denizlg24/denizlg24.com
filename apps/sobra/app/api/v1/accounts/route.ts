import { sobraAccountInput } from "@repo/schemas/sobra";

import { db } from "@/db";
import { accounts } from "@/db/schema";
import { listAccounts } from "@/lib/api/accounts";
import { route } from "@/lib/session";

export const GET = route(({ member }) => listAccounts(member));

export const POST = route(async ({ member, body }) => {
  const { name, currency } = await body(sobraAccountInput);
  await db.insert(accounts).values({
    subject: member.subject,
    name,
    currency: currency ?? member.currency,
  });
  return listAccounts(member);
});
