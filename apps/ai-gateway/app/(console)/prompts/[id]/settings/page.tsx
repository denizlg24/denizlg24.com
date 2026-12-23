import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PromptSettings } from "@/components/prompt-parts";
import { signedIn } from "@/lib/auth";
import { loadPromptRuns, loadPrompts } from "@/lib/prompts";

export const metadata: Metadata = { title: "Prompt settings" };

export default async function PromptSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  const prompts = await loadPrompts();
  const prompt = prompts.find((entry) => entry.id === id);
  if (!prompt) notFound();
  const runs = await loadPromptRuns(id);
  return (
    <PromptSettings
      prompt={prompt}
      runs={runs}
      names={prompts
        .filter((other) => other.id !== id)
        .map((other) => other.name)}
    />
  );
}
