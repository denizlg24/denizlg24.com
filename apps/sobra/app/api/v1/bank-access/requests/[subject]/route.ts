import { sobraBankAccessPatch } from "@repo/schemas/sobra";
import { after } from "next/server";

import { listBankAccess, requireOwner, setShared } from "@/lib/api/bank-access";
import { recheckQuietly } from "@/lib/refresh";
import { route } from "@/lib/session";

export const PATCH = route<{ subject: string }>(async (call) => {
  const { member, params, body } = call;
  requireOwner(member);
  const { shared } = await body(sobraBankAccessPatch);
  await setShared(params.subject, shared);
  after(() => recheckQuietly([params.subject, member.subject]));
  return listBankAccess();
});
