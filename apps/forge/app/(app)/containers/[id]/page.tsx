"use client";

import { formatBytes, formatPercent } from "@repo/cloud-ui/format";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  Facts,
  Figures,
  LoadFailure,
  MetaDot,
} from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import {
  ArrowUpRight,
  Box,
  Check,
  Copy,
  Loader2,
  RotateCw,
} from "lucide-react";
import { notFound, useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { LiveLog } from "@/components/live-log";
import { Ago, CONDITION_TONE, Dot, Meter, TONE_TEXT } from "@/components/marks";
import { api, errorMessage } from "@/lib/api";
import { cloudDeploymentHref } from "@/lib/cloud-links";
import {
  CONDITION_LABELS,
  containerCondition,
  type HostContainer,
  mergeContainers,
  ROLE_LABELS,
} from "@/lib/containers";
import {
  ALL,
  agentQuery,
  LIVE_MS,
  platformContainersQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

const ARM_MS = 4_000;

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="group/copy flex min-w-0 items-center gap-1.5">
      <span className="truncate font-mono text-xs">{value}</span>
      <button
        type="button"
        aria-label="Copy"
        onClick={() =>
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1_200);
          })
        }
        className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/copy:opacity-100 hover:text-accent-strong focus-visible:opacity-100"
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      </button>
    </span>
  );
}

/** Click once to arm, again within a few seconds to restart. */
function RestartButton({ container }: { container: HostContainer }) {
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const restart = async () => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    setPending(true);
    try {
      if (container.deploymentId) {
        await api.containers.restartDeployment(container.deploymentId);
      } else {
        await api.containers.restartPlatform(container.id);
      }
      toast.success(`Restarting ${container.name}`);
      agentQuery.invalidate();
      platformContainersQuery.invalidate();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Button
      size="sm"
      variant={armed ? "destructive" : "outline"}
      onClick={() => void restart()}
      disabled={pending}
    >
      {pending ? <Loader2 className="animate-spin" /> : <RotateCw />}
      {armed ? "Confirm restart" : "Restart"}
    </Button>
  );
}

function OpenInCloud({ deploymentId }: { deploymentId: string }) {
  const [href, setHref] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api
      .deployment(deploymentId)
      .then((deployment) => {
        if (live) setHref(cloudDeploymentHref(deployment));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [deploymentId]);
  if (!href) return null;
  return (
    <Button asChild size="sm" variant="ghost">
      <a href={href}>
        <ArrowUpRight />
        Deployment
      </a>
    </Button>
  );
}

export default function ContainerPage() {
  const params = useParams<{ id: string }>();
  const id = decodeURIComponent(params.id);
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const platform = useQuery(platformContainersQuery, ALL, {
    intervalMs: LIVE_MS,
  });
  const ready = agent.data !== undefined || platform.data !== undefined;
  const container = mergeContainers(
    agent.data?.agent?.containers ?? null,
    platform.data ?? null,
  ).find((entry) => entry.id === id || entry.id.startsWith(id));

  if (!ready) {
    if (agent.loading || platform.loading) {
      return (
        <ConsolePage>
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-96 w-full" />
        </ConsolePage>
      );
    }
    return (
      <ConsolePage>
        <LoadFailure error={agent.error ?? platform.error} />
      </ConsolePage>
    );
  }
  if (!container) notFound();

  const condition = containerCondition(container);
  const tone = CONDITION_TONE[condition];

  return (
    <ConsolePage className="gap-8">
      <ConsoleTitle
        crumbs={[{ href: "/containers", label: "Containers" }]}
        title={container.name}
        mark={<Box className="size-5" />}
        meta={
          <>
            <span className="flex items-center gap-1.5">
              <Dot tone={tone} pulse={condition === "unhealthy"} />
              <span className={TONE_TEXT[tone]}>
                {CONDITION_LABELS[condition]}
              </span>
            </span>
            <MetaDot />
            <span>{container.status}</span>
            <MetaDot />
            <span>{container.project ?? ROLE_LABELS[container.role]}</span>
            {container.slot ? (
              <>
                <MetaDot />
                <span>{container.slot}</span>
              </>
            ) : null}
          </>
        }
        actions={
          <>
            {container.deploymentId ? (
              <OpenInCloud deploymentId={container.deploymentId} />
            ) : null}
            {container.role === "app" || container.role === "platform" ? (
              <RestartButton container={container} />
            ) : null}
          </>
        }
      />

      <div className="flex flex-col gap-4">
        <Figures
          figures={[
            { label: "CPU", value: formatPercent(container.cpuPercent) },
            {
              label: "Memory",
              value:
                container.memoryBytes === null
                  ? "—"
                  : formatBytes(container.memoryBytes),
              detail:
                container.memoryLimitBytes && container.memoryLimitBytes > 0
                  ? `of ${formatBytes(container.memoryLimitBytes)}`
                  : undefined,
            },
            {
              label: "Network in",
              value:
                container.networkRxBytes === null
                  ? "—"
                  : formatBytes(container.networkRxBytes),
              tone: "muted",
            },
            {
              label: "Network out",
              value:
                container.networkTxBytes === null
                  ? "—"
                  : formatBytes(container.networkTxBytes),
              tone: "muted",
            },
            ...(container.pids !== null
              ? [
                  {
                    label: "Processes",
                    value: String(container.pids),
                    tone: "muted" as const,
                  },
                ]
              : []),
          ]}
        />
        {container.memoryPercent !== null ? (
          <div className="flex max-w-md items-center gap-3">
            <Meter
              percent={container.memoryPercent}
              label="Memory against the limit"
            />
            <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
              {container.memoryPercent.toFixed(1)}% of limit
            </span>
          </div>
        ) : null}
      </div>

      <ConsoleSection label="Details">
        <Facts
          items={[
            { label: "Id", value: <CopyValue value={container.id} /> },
            { label: "Image", value: <CopyValue value={container.image} /> },
            { label: "Role", value: ROLE_LABELS[container.role] },
            ...(container.health
              ? [{ label: "Health check", value: container.health }]
              : []),
            ...(container.deploymentId
              ? [
                  {
                    label: "Deployment",
                    value: <CopyValue value={container.deploymentId} />,
                  },
                ]
              : []),
            ...(container.createdAt
              ? [
                  {
                    label: "Created",
                    value: (
                      <span className={cn("text-[13px]")}>
                        <Ago value={container.createdAt} suffix />
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </ConsoleSection>

      {container.role === "app" ? (
        <ConsoleSection label="Logs">
          <LiveLog
            name={container.name}
            open={(onLine, signal) =>
              api.containers.logs(container.id, onLine, signal)
            }
          />
        </ConsoleSection>
      ) : null}
    </ConsolePage>
  );
}
