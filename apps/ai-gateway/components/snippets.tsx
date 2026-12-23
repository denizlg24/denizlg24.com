"use client";

import { ConsoleSection } from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import { CopyButton } from "@repo/ui/copy-button";
import { useId, useState } from "react";
import type { Snippet } from "@/lib/snippets";

export function Snippets({
  label = "Use",
  snippets,
}: {
  label?: string;
  snippets: readonly Snippet[];
}) {
  const name = useId();
  const [chosen, setChosen] = useState(snippets[0]?.id ?? "");
  const snippet = snippets.find((entry) => entry.id === chosen) ?? snippets[0];
  if (!snippet) return null;
  return (
    <ConsoleSection label={label}>
      <div className="flex flex-wrap items-center gap-2">
        <ChoiceGroup
          name={name}
          label="Client"
          value={snippet.id}
          options={snippets.map((entry) => ({
            value: entry.id,
            label: entry.label,
          }))}
          onChange={setChosen}
        />
        <span className="flex-1" />
        {snippet.file ? (
          <span className="font-mono text-xs text-muted-foreground">
            {snippet.file}
          </span>
        ) : null}
        <CopyButton value={snippet.code} label={`Copy ${snippet.label}`} />
      </div>
      <pre className="overflow-x-auto border-y border-border/60 py-3 font-mono text-xs leading-relaxed text-accent-strong">
        {snippet.code}
      </pre>
    </ConsoleSection>
  );
}
