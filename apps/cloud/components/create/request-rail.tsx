"use client";

import { FilterTabs } from "@repo/ui/toolbar";
import { useState } from "react";
import { CodeBlock } from "@/components/console/code-block";

type View = "json" | "terraform";

/**
 * The create request as it will be sent, kept live beside the form, with the
 * same resource as Terraform one toggle away.
 */
export function RequestRail({
  method,
  path,
  body,
  hcl,
}: {
  method: string;
  path: string;
  body: unknown;
  /** Null when Terraform has no resource for the type. */
  hcl: string | null;
}) {
  const [view, setView] = useState<View>("json");
  const shown: View = hcl === null ? "json" : view;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
          Request
        </span>
        {hcl !== null ? (
          <FilterTabs
            value={shown}
            onChange={setView}
            options={[
              { value: "json", label: "JSON" },
              { value: "terraform", label: "Terraform" },
            ]}
          />
        ) : null}
      </div>
      {shown === "json" ? (
        <CodeBlock
          label={`${method} ${path}`}
          language="json"
          code={JSON.stringify(body, null, 2)}
          copyLabel="Copy request"
          maxHeight="max-h-[calc(100dvh-14rem)]"
        />
      ) : (
        <CodeBlock
          label="main.tf"
          language="hcl"
          code={hcl ?? ""}
          copyLabel="Copy Terraform"
          maxHeight="max-h-[calc(100dvh-14rem)]"
        />
      )}
    </div>
  );
}
