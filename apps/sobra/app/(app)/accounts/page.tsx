import type { Metadata } from "next";

import { Accounts } from "@/components/accounts";
import { Hydrate } from "@/components/hydrate";
import { listAccounts } from "@/lib/api/accounts";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Accounts" };

export default async function AccountsPage() {
  const member = await pageMember("/accounts");
  return (
    <Hydrate data={[[keys.accounts, await listAccounts(member)]]}>
      <Accounts />
    </Hydrate>
  );
}
