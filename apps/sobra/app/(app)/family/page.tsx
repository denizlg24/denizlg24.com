import type { Metadata } from "next";

import { Family } from "@/components/family";
import { Hydrate } from "@/components/hydrate";
import { family } from "@/lib/api/family";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "Family" };

export default async function FamilyPage() {
  const member = await pageMember("/family");
  return (
    <Hydrate data={[[keys.family, await family(member)]]}>
      <Family />
    </Hydrate>
  );
}
