import { sobraCategoryDelete, sobraCategoryInput } from "@repo/schemas/sobra";
import { after } from "next/server";

import { removeCategory, renameCategory } from "@/lib/api/categories";
import { settleQuietly } from "@/lib/refresh";
import { ownId, route } from "@/lib/session";

type Params = { id: string };

export const PATCH = route<Params>(async ({ member, params, body }) => {
  const { name } = await body(sobraCategoryInput);
  await renameCategory(member.subject, ownId(params.id), name);
});

export const DELETE = route<Params>(async ({ member, params, body }) => {
  const { moveTo } = await body(sobraCategoryDelete);
  await removeCategory(member.subject, ownId(params.id), moveTo);
  after(() => settleQuietly(member.subject));
});
