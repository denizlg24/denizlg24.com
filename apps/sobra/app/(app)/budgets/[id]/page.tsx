import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { BudgetDetail } from "@/components/budget-detail";
import { Hydrate } from "@/components/hydrate";
import { budgetDetail } from "@/lib/api/budgets";
import { keys } from "@/lib/client/keys";
import { ownId, pageMember, Refusal } from "@/lib/session";

export const metadata: Metadata = { title: "Budget" };

export default async function BudgetPage({
  params,
}: PageProps<"/budgets/[id]">) {
  const { id } = await params;
  const member = await pageMember(`/budgets/${id}`);
  const detail = await Promise.resolve()
    .then(() => budgetDetail(member, ownId(id)))
    .catch((error: unknown) => {
      if (error instanceof Refusal && error.status === 404) return null;
      throw error;
    });
  if (!detail) notFound();
  return (
    <Hydrate data={[[keys.budget(id), detail]]}>
      <BudgetDetail id={id} />
    </Hydrate>
  );
}
