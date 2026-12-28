import { sobraBudgetInput } from "@repo/schemas/sobra";
import { after } from "next/server";
import { z } from "zod";

import { addBudgets, listBudgets } from "@/lib/api/budgets";
import { settleQuietly } from "@/lib/refresh";
import { route } from "@/lib/session";

export const GET = route(({ member }) => listBudgets(member));

/** One, or a whole set of suggestions at once. */
const inputs = z.union([
  sobraBudgetInput.transform((budget) => [budget]),
  z.array(sobraBudgetInput).min(1).max(40),
]);

export const POST = route(async ({ member, body }) => {
  await addBudgets(member, await body(inputs));
  after(() => settleQuietly(member.subject));
  return listBudgets(member);
});
