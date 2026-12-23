"use client";

import { ConsoleSection } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { useCopy } from "@repo/ui/copy-button";
import { Check, Copy } from "lucide-react";
import { keySnippets } from "@/lib/snippets";
import { Snippets } from "./snippets";

/** A key's secret while the page that made it is open; nothing keeps it after. */
export function SecretOnce({
  secret,
  base,
  model,
}: {
  secret: string;
  base: string;
  model: string;
}) {
  const { copied, failed, copy } = useCopy();
  return (
    <>
      <ConsoleSection label="Secret">
        <div className="flex flex-wrap items-center gap-3 border-l-2 border-accent-strong py-1 pl-4">
          <code
            data-secret
            className="min-w-0 flex-1 font-mono text-sm break-all text-accent-strong select-all"
          >
            {secret}
          </code>
          <Button onClick={() => void copy(secret)}>
            {copied ? <Check /> : <Copy />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <p
          role={failed ? "alert" : undefined}
          className={
            failed
              ? "text-xs text-status-critical"
              : "text-xs text-muted-foreground"
          }
        >
          {failed ? "Clipboard unavailable" : "Shown once"}
        </p>
      </ConsoleSection>
      <Snippets snippets={keySnippets({ base, model, secret })} />
    </>
  );
}
