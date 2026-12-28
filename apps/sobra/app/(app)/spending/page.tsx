import { sobraPaymentsQuery } from "@repo/schemas/sobra";
import type { Metadata } from "next";

import { Hydrate } from "@/components/hydrate";
import { Spending } from "@/components/spending";
import { listBudgets } from "@/lib/api/budgets";
import { listCategories } from "@/lib/api/categories";
import { searchPayments } from "@/lib/api/payments";
import { keys } from "@/lib/client/keys";
import { readView, spendingRequest } from "@/lib/client/spending";
import { todayIn } from "@/lib/money/dates";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Spending" };

export default async function SpendingPage({
  searchParams,
}: PageProps<"/spending">) {
  const member = await pageMember("/spending");
  const today = todayIn(member.timezone);
  const params = new URLSearchParams(
    Object.entries(await searchParams).flatMap(([key, value]) =>
      typeof value === "string" ? [[key, value]] : [],
    ),
  );
  const request = spendingRequest(readView(params), today);
  const [page, budgets, categories] = await Promise.all([
    searchPayments(
      member,
      sobraPaymentsQuery.parse(
        Object.fromEntries(new URLSearchParams(request)),
      ),
    ),
    listBudgets(member),
    listCategories(member.subject),
  ]);
  return (
    <Hydrate
      data={[
        [keys.payments(request), { pages: [page], pageParams: [0] }],
        [keys.budgets, budgets],
        [keys.categories, categories],
      ]}
    >
      <Spending today={today} />
    </Hydrate>
  );
}
