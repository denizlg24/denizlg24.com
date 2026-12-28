import type { Metadata } from "next";

import { Check } from "@/components/check";
import { Hydrate } from "@/components/hydrate";
import { listCategories } from "@/lib/api/categories";
import { overview } from "@/lib/api/overview";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export const metadata: Metadata = { title: "To check" };

export default async function CheckPage({ searchParams }: PageProps<"/check">) {
  const member = await pageMember("/check");
  const [{ first }, data, categories] = await Promise.all([
    searchParams,
    overview(member),
    listCategories(member.subject),
  ]);
  return (
    <Hydrate
      data={[
        [keys.overview, data],
        [keys.categories, categories],
      ]}
    >
      <Check first={typeof first === "string" ? first : null} />
    </Hydrate>
  );
}
