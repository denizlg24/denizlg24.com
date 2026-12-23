import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RecentTraces } from "@/components/recent-traces";
import { Snippets } from "@/components/snippets";
import { signedIn } from "@/lib/auth";
import { apiUrl } from "@/lib/env";
import { loadModels } from "@/lib/models";
import { loadPrompts, loadVersions } from "@/lib/prompts";
import { promptSnippets } from "@/lib/snippets";
import { variablesOf } from "@/lib/template";
import { loadTracePage } from "@/lib/traces";

export const metadata: Metadata = { title: "Prompt use" };

export default async function PromptUsePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  const prompts = await loadPrompts();
  const prompt = prompts.find((entry) => entry.id === id);
  if (!prompt) notFound();
  const query = `range=30d&prompt=${id}`;
  const [versions, models, traces] = await Promise.all([
    loadVersions(id),
    loadModels(),
    loadTracePage(new URLSearchParams(query), Date.now(), 10),
  ]);
  const version =
    versions.find((entry) => entry.version === prompt.productionVersion) ??
    versions[0];
  return (
    <div className="flex max-w-4xl flex-col gap-10">
      <Snippets
        label="Snippet"
        snippets={promptSnippets({
          base: apiUrl(),
          name: prompt.name,
          version:
            prompt.productionVersion === null ? prompt.latestVersion : null,
          model:
            version?.modelId ??
            models.find((model) => model.enabled)?.id ??
            "model",
          variables: variablesOf(version?.messages ?? []),
        })}
      />
      <RecentTraces traces={traces.rows} query={query} by="key" />
    </div>
  );
}
