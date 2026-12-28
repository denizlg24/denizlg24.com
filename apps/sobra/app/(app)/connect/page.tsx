import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ConnectGuide } from "@/components/connect-guide";
import { Hydrate } from "@/components/hydrate";
import { bankAccessOf } from "@/lib/api/bank-access";
import { banksConfigured } from "@/lib/bank/enable-banking";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Connect a bank" };

export default async function ConnectPage() {
  const member = await pageMember("/connect");
  if (!banksConfigured()) redirect("/accounts");
  return (
    <Hydrate data={[[keys.bankAccess, await bankAccessOf(member)]]}>
      <ConnectGuide />
    </Hydrate>
  );
}
