import { sobraBudgetPatch } from "@repo/schemas/sobra";
import { after } from "next/server";

import { budgetDetail, editBudget, removeBudget } from "@/lib/api/budgets";
import { settleQuietly } from "@/lib/refresh";
import { ownId, route } from "@/lib/session";

type Params = { id: string };

export const GET = route<Params>(({ member, params }) =>
  budgetDetail(member, ownId(params.id)),
);

export const PATCH = route<Params>(async ({ member, params, body }) => {
  const id = ownId(params.id);
  await editBudget(member, id, await body(sobraBudgetPatch));
  after(() => settleQuietly(member.subject));
  return budgetDetail(member, id);
});

export const DELETE = route<Params>(async ({ member, params }) => {
  await removeBudget(member.subject, ownId(params.id));
  after(() => settleQuietly(member.subject));
});
