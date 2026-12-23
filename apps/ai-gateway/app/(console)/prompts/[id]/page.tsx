import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PromptEditor } from "@/components/prompt-editor";
import { signedIn } from "@/lib/auth";
import { type SearchRecord, toParams } from "@/lib/filters";
import { loadModels } from "@/lib/models";
import { loadPrompt, loadVersions } from "@/lib/prompts";

export const metadata: Metadata = { title: "Prompt" };

export default async function PromptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  const prompt = await loadPrompt(id);
  if (!prompt) notFound();
  const wanted = Number(toParams(await searchParams).get("version"));
  const [versions, models] = await Promise.all([
    loadVersions(id),
    loadModels(),
  ]);
  const version =
    versions.find((entry) => entry.version === wanted) ?? versions[0];
  if (!version) notFound();
  return (
    <PromptEditor
      key={`${version.version}-${prompt.latestVersion}`}
      prompt={{
        id: prompt.id,
        name: prompt.name,
        latest: prompt.latestVersion,
      }}
      version={version}
      models={models.map((model) => ({
        id: model.id,
        enabled: model.enabled,
        defaultParams: model.defaultParams,
      }))}
    />
  );
}
