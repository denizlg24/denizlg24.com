import type { Metadata } from "next";

import { Categories } from "@/components/categories";
import { Hydrate } from "@/components/hydrate";
import { listBudgets } from "@/lib/api/budgets";
import { listCategories } from "@/lib/api/categories";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Categories" };

export default async function CategoriesPage() {
  const member = await pageMember("/budgets/categories");
  const [categories, budgets] = await Promise.all([
    listCategories(member.subject),
    listBudgets(member),
  ]);
  return (
    <Hydrate
      data={[
        [keys.categories, categories],
        [keys.budgets, budgets],
      ]}
    >
      <Categories />
    </Hydrate>
  );
}
