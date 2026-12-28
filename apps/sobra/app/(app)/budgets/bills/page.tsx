import type { Metadata } from "next";

import { Bills } from "@/components/bills";
import { Hydrate } from "@/components/hydrate";
import { listCategories } from "@/lib/api/categories";
import { listRecurring } from "@/lib/api/recurring";
import { keys } from "@/lib/client/keys";
import { todayIn } from "@/lib/money/dates";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Bills" };

export default async function BillsPage() {
  const member = await pageMember("/budgets/bills");
  const [recurring, categories] = await Promise.all([
    listRecurring(member),
    listCategories(member.subject),
  ]);
  return (
    <Hydrate
      data={[
        [keys.recurring, recurring],
        [keys.categories, categories],
      ]}
    >
      <Bills today={todayIn(member.timezone)} />
    </Hydrate>
  );
}
