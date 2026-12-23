import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  MetaDot,
} from "@repo/console/page";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PromoteButton } from "@/components/prompt-parts";
import { Ago } from "@/components/time";
import { signedIn } from "@/lib/auth";
import { loadPrompt } from "@/lib/prompts";

export default async function PromptLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  if (!(await signedIn())) return null;
  const prompt = await loadPrompt((await params).id);
  if (!prompt) notFound();
  const base = `/prompts/${prompt.id}`;
  return (
    <ConsolePage width="wide" className="gap-8">
      <ConsoleTitle
        crumbs={[{ href: "/prompts", label: "Prompts" }]}
        title={prompt.name}
        meta={
          <>
            <span>
              {prompt.productionVersion
                ? `production v${prompt.productionVersion}`
                : "not in production"}
            </span>
            <MetaDot />
            <span>latest v{prompt.latestVersion}</span>
            <MetaDot />
            <span>
              saved <Ago at={prompt.updatedAt} />
            </span>
            {prompt.archivedAt === null ? null : (
              <>
                <MetaDot />
                <span className="text-status-warning">archived</span>
              </>
            )}
          </>
        }
        actions={
          prompt.productionVersion === prompt.latestVersion ? null : (
            <PromoteButton
              promptId={prompt.id}
              version={prompt.latestVersion}
              production={prompt.productionVersion}
            />
          )
        }
      >
        {prompt.description ? (
          <p className="text-[13px] text-muted-foreground">
            {prompt.description}
          </p>
        ) : null}
      </ConsoleTitle>
      <ConsoleTabs
        tabs={[
          { href: base, label: "Editor", exact: true },
          { href: `${base}/versions`, label: "Versions" },
          { href: `${base}/use`, label: "Use" },
          { href: `${base}/settings`, label: "Settings" },
        ]}
      />
      {children}
    </ConsolePage>
  );
}
