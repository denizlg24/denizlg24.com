import { sobraBankAccessInput } from "@repo/schemas/sobra";
import { after } from "next/server";

import { askForBankAccess, bankAccessOf } from "@/lib/api/bank-access";
import { recheckQuietly } from "@/lib/refresh";
import { route } from "@/lib/session";

export const GET = route(({ member }) => bankAccessOf(member));

export const POST = route(async ({ member, body }) => {
  const changed = await askForBankAccess(
    member,
    await body(sobraBankAccessInput),
  );
  after(() => recheckQuietly(changed));
  return bankAccessOf(member);
});
