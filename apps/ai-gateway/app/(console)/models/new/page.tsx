import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { FreshForm } from "@/components/fresh-form";
import { ModelForm } from "@/components/model-form";
import { signedIn } from "@/lib/auth";
import { type SearchRecord, toParams } from "@/lib/filters";
import { BLANK_MODEL } from "@/lib/model-draft";
import { loadModels } from "@/lib/models";

export const metadata: Metadata = { title: "New model" };

export default async function NewModelPage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const from = toParams(await searchParams).get("from");
  const models = await loadModels();
  const source = models.find((model) => model.id === from);
  const { revision, createdAt, updatedAt, ...config } = source ?? {
    ...BLANK_MODEL,
    revision: 0,
    createdAt: 0,
    updatedAt: 0,
  };
  return (
    <ConsolePage>
      <ConsoleTitle
        crumbs={[{ href: "/models", label: "Models" }]}
        title="New model"
      />
      <FreshForm>
        <ModelForm
          revision={null}
          model={{ ...config, id: "", aliases: [], enabled: true }}
          taken={models.flatMap((model) => [model.id, ...model.aliases])}
          keyEnvs={[
            ...new Set(
              models.flatMap((model) =>
                model.upstreamKeyEnv ? [model.upstreamKeyEnv] : [],
              ),
            ),
          ]}
        />
      </FreshForm>
    </ConsolePage>
  );
}
