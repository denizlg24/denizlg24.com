"use client";

import type { DeploymentFeedItem } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { ChevronsUpDown } from "lucide-react";
import { Combobox, type ComboboxOption } from "@/components/console/combobox";
import { DeploymentDot } from "@/components/console/deployment-list";
import { useNow } from "@/components/console/use-now";
import { branchOf, shortSha } from "@/lib/console/feeds";
import { shortAge } from "@/lib/console/format";

/** Empty value: whatever production is serving now, resolved by the API. */
export const CURRENT_PRODUCTION = "";

/**
 * Picks which running container a site's logs or shell attach to: current
 * production by default, or any ready deployment (newest first), searchable by
 * sha, message and branch.
 */
export function DeploymentPicker({
  deployments,
  value,
  onChange,
  label = "Deployment",
}: {
  deployments: readonly DeploymentFeedItem[];
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  const now = useNow();
  const ready = deployments.filter(
    (deployment) => deployment.status === "ready",
  );
  const selected = ready.find((deployment) => deployment.id === value);
  const options: ComboboxOption[] = [
    {
      value: CURRENT_PRODUCTION,
      label: "Production",
      hint: "current",
      keywords: ["production", "live"],
    },
    ...ready.map((deployment) => ({
      value: deployment.id,
      label:
        `${shortSha(deployment.gitSha)}  ${deployment.gitMessage ?? ""}`.trim(),
      icon: <DeploymentDot status={deployment.status} />,
      hint: `${deployment.kind === "production" ? "" : `${deployment.kind} · `}${shortAge(deployment.createdAt, now)}`,
      keywords: [
        deployment.gitSha,
        deployment.id,
        branchOf(deployment.gitRef),
        deployment.kind,
      ],
      group: "Ready",
    })),
  ];
  return (
    <Combobox
      options={options}
      value={[value]}
      onChange={(next) => onChange(next[0] ?? CURRENT_PRODUCTION)}
      placeholder="Search sha, message, branch"
      contentClassName="w-80"
      trigger={
        <Button
          variant="ghost"
          size="xs"
          aria-label={label}
          className="max-w-56 font-mono text-[11px] text-accent-strong"
        >
          <span className="truncate">
            {selected
              ? shortSha(selected.gitSha)
              : value
                ? value.slice(0, 8)
                : "production"}
          </span>
          <ChevronsUpDown className="text-muted-foreground" />
        </Button>
      }
    />
  );
}
