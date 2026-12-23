import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import { FreshForm } from "@/components/fresh-form";
import { PromptEditor } from "@/components/prompt-editor";
import { signedIn } from "@/lib/auth";
import { loadModels } from "@/lib/models";
import { loadPrompts } from "@/lib/prompts";

export const metadata: Metadata = { title: "New prompt" };

export default async function NewPromptPage() {
  if (!(await signedIn())) return null;
  const [models, prompts] = await Promise.all([loadModels(), loadPrompts()]);
  return (
    <ConsolePage width="wide" className="gap-8">
      <ConsoleTitle
        crumbs={[{ href: "/prompts", label: "Prompts" }]}
        title="New prompt"
      />
      <FreshForm>
        <PromptEditor
          prompt={null}
          version={{
            version: 1,
            messages: [
              { role: "system", content: "" },
              { role: "user", content: "{{input}}" },
            ],
            params: {},
            modelId: null,
          }}
          models={models.map(({ id, enabled, defaultParams }) => ({
            id,
            enabled,
            defaultParams,
          }))}
          names={prompts.map((prompt) => prompt.name)}
        />
      </FreshForm>
    </ConsolePage>
  );
}
