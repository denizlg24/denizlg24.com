import { sobraAccountPatch } from "@repo/schemas/sobra";
import { after } from "next/server";

import { editAccount, listAccounts, removeAccount } from "@/lib/api/accounts";
import { settleQuietly } from "@/lib/refresh";
import { ownId, route } from "@/lib/session";

type Params = { id: string };

export const PATCH = route<Params>(async ({ member, params, body }) => {
  const patch = await body(sobraAccountPatch);
  await editAccount(member.subject, ownId(params.id), patch);
  if (patch.hidden !== undefined) after(() => settleQuietly(member.subject));
  return listAccounts(member);
});

export const DELETE = route<Params>(async ({ member, params }) => {
  await removeAccount(member.subject, ownId(params.id));
  after(() => settleQuietly(member.subject));
  return listAccounts(member);
});
