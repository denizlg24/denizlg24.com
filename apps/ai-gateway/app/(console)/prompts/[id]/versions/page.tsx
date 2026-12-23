import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PromptVersions } from "@/components/prompt-parts";
import { signedIn } from "@/lib/auth";
import { loadPrompt, loadPromptUse, loadVersions } from "@/lib/prompts";

export const metadata: Metadata = { title: "Prompt versions" };

export default async function PromptVersionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const prompt = await loadPrompt((await params).id);
  if (!prompt) notFound();
  const [versions, use] = await Promise.all([
    loadVersions(prompt.id),
    loadPromptUse(prompt.id),
  ]);
  return <PromptVersions prompt={prompt} versions={versions} use={use} />;
}
