"use client";

import type { Resource } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { ChevronsUpDown } from "lucide-react";
import { Combobox } from "@/components/console/combobox";
import { useUrlState } from "@/components/console/use-url-state";
import { LogViewer } from "@/components/logs/log-viewer";
import { siteDeploymentsQuery, siteKey } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { runtimeLogSource } from "@/lib/runtime";
import { DeploymentPicker } from "./deployment-picker";

export const TAIL_SIZES = [100, 500, 1000, 5000] as const;
const DEFAULT_TAIL = 500;

/** `?tail=` as one of the offered sizes; anything else is the default. */
export function tailFrom(value: string): number {
  const parsed = Number(value);
  return TAIL_SIZES.some((size) => size === parsed) ? parsed : DEFAULT_TAIL;
}

/** The site's live container output, from current production or a picked deployment. */
export function SiteLogsTab({ resource }: { resource: Resource }) {
  const url = useUrlState();
  const feed = useQuery(
    siteDeploymentsQuery,
    siteKey(resource.group, resource.name),
    { intervalMs: 30_000 },
  );
  const deploymentId = url.get("deployment");
  const tail = tailFrom(url.get("tail"));
  return (
    <LogViewer
      source={runtimeLogSource(resource.id, {
        deploymentId: deploymentId || undefined,
        tail,
      })}
      sourceKey={`${resource.id}|${deploymentId}|${tail}`}
      label={resource.name}
      levels
      pausable
      fileName={`${resource.name}-runtime`}
      heightClassName="h-[68vh] min-h-96"
      controls={
        <>
          <DeploymentPicker
            deployments={feed.data ?? []}
            value={deploymentId}
            onChange={(value) => url.set({ deployment: value })}
          />
          <Combobox
            options={TAIL_SIZES.map((size) => ({
              value: String(size),
              label: `Last ${size.toLocaleString()}`,
            }))}
            value={[String(tail)]}
            onChange={(next) =>
              url.set({
                tail:
                  next[0] && next[0] !== String(DEFAULT_TAIL) ? next[0] : null,
              })
            }
            placeholder="Tail"
            contentClassName="w-40"
            trigger={
              <Button
                variant="ghost"
                size="xs"
                aria-label="Tail"
                className="font-mono text-[11px] text-muted-foreground tabular-nums"
              >
                tail {tail}
                <ChevronsUpDown />
              </Button>
            }
          />
        </>
      }
    />
  );
}
