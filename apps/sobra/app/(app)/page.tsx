import { Hydrate } from "@/components/hydrate";
import { Overview } from "@/components/overview";
import { suggestBudgets } from "@/lib/api/budgets";
import { overview } from "@/lib/api/overview";
import { banksConfigured } from "@/lib/bank/enable-banking";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export default async function OverviewPage() {
  const member = await pageMember("/");
  const data = await overview(member);
  return (
    <Hydrate
      data={[
        [keys.overview, data],
        ...(data.budgets.length === 0
          ? [[keys.suggestions, await suggestBudgets(member)] as const]
          : []),
      ]}
    >
      <Overview canConnect={banksConfigured()} />
    </Hydrate>
  );
}
