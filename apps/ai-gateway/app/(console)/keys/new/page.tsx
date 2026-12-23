import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { FreshForm } from "@/components/fresh-form";
import { KeyForm } from "@/components/key-form";
import { signedIn } from "@/lib/auth";
import { apiUrl } from "@/lib/env";
import { loadKeys, loadKeyTags } from "@/lib/keys";
import { loadModels } from "@/lib/models";

export const metadata: Metadata = { title: "New key" };

export default async function NewKeyPage() {
  if (!(await signedIn())) return null;
  const [keys, models, tags] = await Promise.all([
    loadKeys(),
    loadModels(),
    loadKeyTags(),
  ]);
  return (
    <ConsolePage>
      <ConsoleTitle
        crumbs={[{ href: "/keys", label: "Keys" }]}
        title="New key"
      />
      <FreshForm>
        <KeyForm
          models={models.map(({ id, enabled }) => ({ id, enabled }))}
          tags={tags}
          names={keys.map((key) => key.name)}
          base={apiUrl()}
        />
      </FreshForm>
    </ConsolePage>
  );
}
