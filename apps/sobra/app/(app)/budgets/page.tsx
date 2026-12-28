import type { Metadata } from "next";

import { Budgets } from "@/components/budgets";
import { Hydrate } from "@/components/hydrate";
import { listBudgets, suggestBudgets } from "@/lib/api/budgets";
import { listCategories } from "@/lib/api/categories";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Budgets" };

export default async function BudgetsPage() {
  const member = await pageMember("/budgets");
  const [budgets, suggestions, categories] = await Promise.all([
    listBudgets(member),
    suggestBudgets(member),
    listCategories(member.subject),
  ]);
  return (
    <Hydrate
      data={[
        [keys.budgets, budgets],
        [keys.suggestions, suggestions],
        [keys.categories, categories],
      ]}
    >
      <Budgets />
    </Hydrate>
  );
}
