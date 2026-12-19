"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { deployApi } from "@repo/cloud-ui/deploy/api";
import type { Deployment } from "@repo/schemas/cloud";
import { parseResourceId } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Properties, Property } from "@repo/ui/properties";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { FilterTabs } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import {
  ArrowUpFromLine,
  Ban,
  ExternalLink,
  GitBranch,
  Loader2,
  RotateCcw,
  Undo2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { CodeBlock, CopyInline } from "@/components/console/code-block";
import { DeploymentDot } from "@/components/console/deployment-list";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { TypedConfirm } from "@/components/console/typed-confirm";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import { LiveMoment } from "@/components/import/live-moment";
import { LogViewer } from "@/components/logs/log-viewer";
import {
  ACTION_LABEL,
  type DeploymentAction,
  deploymentActions,
  hasRuntime,
  isDestructiveAction,
} from "@/lib/console/deployment-actions";
import {
  branchOf,
  deploymentTone,
  isOpenDeployment,
  shortSha,
} from "@/lib/console/feeds";
import { shortAge, shortDuration } from "@/lib/console/format";
import { deploymentHref, resourceTabHref } from "@/lib/console/routes";
import {
  deploymentQuery,
  deploymentsFeedQuery,
  siteDeploymentsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { buildLogSource, runtimeLogSource } from "@/lib/runtime";
import { PreviewShare } from "./preview-share";

const ACTION_ICON: Record<DeploymentAction, ReactNode> = {
  redeploy: <RotateCcw />,
  promote: <ArrowUpFromLine />,
  rollback: <Undo2 />,
  cancel: <Ban />,
};

const STATUS_TEXT: Record<ReturnType<typeof deploymentTone>, string> = {
  good: "text-status-good",
  critical: "text-status-critical",
  busy: "text-status-warning",
  muted: "text-muted-foreground",
};

function Dot() {
  return (
    <span aria-hidden className="text-border">
      ·
    </span>
  );
}

/** Ready minus start, or now minus start while it runs. */
function elapsed(deployment: Deployment, now: number): number | null {
  if (
    deployment.buildDurationMs !== null &&
    !isOpenDeployment(deployment.status)
  ) {
    return deployment.buildDurationMs;
  }
  if (deployment.startedAt === null) return null;
  const end = deployment.readyAt
    ? Date.parse(deployment.readyAt)
    : isOpenDeployment(deployment.status)
      ? now
      : deployment.stoppedAt
        ? Date.parse(deployment.stoppedAt)
        : null;
  return end === null
    ? null
    : Math.max(0, end - Date.parse(deployment.startedAt));
}

function bytes(value: number | null): string {
  if (value === null) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function Dash() {
  return <span className="text-muted-foreground">—</span>;
}

function When({ iso, now }: { iso: string | null; now: number }) {
  if (!iso) return <Dash />;
  return (
    <time
      dateTime={iso}
      title={new Date(iso).toLocaleString()}
      className="tabular-nums"
    >
      {new Date(iso).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })}
      <span className="ml-2 text-xs text-muted-foreground">
        {shortAge(iso, now)}
      </span>
    </time>
  );
}

function Actions({
  deployment,
  siteId,
  site,
}: {
  deployment: Deployment;
  siteId: string;
  site: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<DeploymentAction | null>(null);
  const [confirming, setConfirming] = useState<DeploymentAction | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const actions = deploymentActions(deployment);
  const keyword = shortSha(deployment.gitSha);

  const refresh = () => {
    deploymentQuery.invalidate(deployment.id);
    siteDeploymentsQuery.invalidate();
    deploymentsFeedQuery.invalidate();
  };

  const run = async (action: DeploymentAction) => {
    setPending(action);
    setFailure(null);
    setWarning(null);
    try {
      if (action === "redeploy" || action === "rollback") {
        const created =
          action === "redeploy"
            ? await deployApi.retry(deployment.id)
            : await deployApi.rollback(deployment.id);
        refresh();
        setConfirming(null);
        const href = deploymentHref(siteId, created.id);
        if (href) router.push(href);
        return;
      }
      if (action === "promote") {
        const result = await deployApi.promote(deployment.id);
        if (result.warning) setWarning(result.warning);
      } else {
        await deployApi.cancel(deployment.id);
      }
      setConfirming(null);
      refresh();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(null);
    }
  };

  if (actions.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 md:items-end">
      <div className="flex flex-wrap items-center gap-1 md:justify-end">
        {actions.map((action) => (
          <Button
            key={action}
            variant="ghost"
            size="sm"
            disabled={pending !== null}
            onClick={() =>
              isDestructiveAction(action)
                ? setConfirming(action)
                : void run(action)
            }
          >
            {pending === action ? (
              <Loader2 className="animate-spin" />
            ) : (
              ACTION_ICON[action]
            )}
            {ACTION_LABEL[action]}
          </Button>
        ))}
      </div>
      {failure && confirming === null ? (
        <p
          role="alert"
          className="max-w-80 text-xs text-status-critical md:text-right"
        >
          {failure}
        </p>
      ) : null}
      {warning ? (
        <p
          role="status"
          className="max-w-80 text-xs text-status-warning md:text-right"
        >
          {warning}
        </p>
      ) : null}
      {confirming ? (
        <TypedConfirm
          open
          onOpenChange={(open) => {
            if (!open) {
              setConfirming(null);
              setFailure(null);
            }
          }}
          title={`${ACTION_LABEL[confirming]} ${site} ${keyword}`}
          keyword={keyword}
          actionLabel={ACTION_LABEL[confirming]}
          pending={pending !== null}
          error={failure}
          onConfirm={() => void run(confirming)}
        >
          <p className="text-muted-foreground">
            {confirming === "cancel"
              ? `Stops the ${deployment.status} run.`
              : confirming === "promote"
                ? `Production serves ${keyword} without a rebuild.`
                : `A fresh production build of ${keyword}.`}
          </p>
        </TypedConfirm>
      ) : null}
    </div>
  );
}

function Header({
  deployment,
  siteId,
  site,
}: {
  deployment: Deployment;
  siteId: string;
  site: string;
}) {
  const open = isOpenDeployment(deployment.status);
  const now = useNow(1_000, open);
  const tone = deploymentTone(deployment.status);
  const duration = elapsed(deployment, now);
  const message = deployment.gitMessage?.split("\n")[0]?.trim();
  const slot =
    deployment.kind === "environment" && deployment.environmentName
      ? deployment.environmentName
      : deployment.kind;
  return (
    <header className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:gap-x-6">
      <div className="contents">
        <h1 className="min-w-0 font-calistoga text-2xl leading-tight break-words text-accent-strong md:text-3xl">
          {message || `Deployment ${shortSha(deployment.gitSha)}`}
        </h1>
        <div className="order-3 -ml-2.5 md:order-none md:col-start-2 md:row-span-2 md:row-start-1 md:ml-0">
          <div className="flex flex-col gap-1 md:items-end">
            <Actions deployment={deployment} siteId={siteId} site={site} />
            <PreviewShare deployment={deployment} />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground md:col-start-1">
        <span
          aria-live="polite"
          className={cn(
            "inline-flex items-center gap-1.5 font-medium",
            STATUS_TEXT[tone],
          )}
        >
          <DeploymentDot status={deployment.status} />
          {deployment.status}
          {open && deployment.phase ? (
            <span className="font-normal text-muted-foreground">
              {deployment.phase}
            </span>
          ) : null}
        </span>
        <Dot />
        <CopyInline
          value={deployment.gitSha}
          label="Copy commit"
          className="font-mono text-foreground"
        >
          {shortSha(deployment.gitSha)}
        </CopyInline>
        <Dot />
        <span className="inline-flex items-center gap-1 font-mono">
          <GitBranch aria-hidden className="size-3" />
          {branchOf(deployment.gitRef)}
        </span>
        <Dot />
        <span>{slot}</span>
        <Dot />
        <span>{deployment.triggeredBy}</span>
        <Dot />
        <time
          dateTime={deployment.createdAt}
          title={new Date(deployment.createdAt).toLocaleString()}
          className="tabular-nums"
        >
          {shortAge(deployment.createdAt, now)}
          {shortAge(deployment.createdAt, now) === "now" ? "" : " ago"}
        </time>
        {duration !== null ? (
          <>
            <Dot />
            <span className="tabular-nums" title={open ? "Running" : "Took"}>
              {shortDuration(duration)}
            </span>
          </>
        ) : null}
        {deployment.status === "ready" ? (
          <>
            <Dot />
            <a
              href={deployment.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-w-0 items-center gap-1 font-mono text-foreground hover:text-accent-strong hover:underline"
            >
              <span className="truncate">
                {deployment.url.replace(/^https?:\/\//, "")}
              </span>
              <ExternalLink aria-hidden className="size-3 shrink-0" />
            </a>
          </>
        ) : null}
      </div>
      {deployment.error ? (
        <CodeBlock
          code={deployment.error}
          copyLabel="Copy error"
          maxHeight="max-h-40"
          wrap
          className="order-4 mt-2 md:order-none md:col-span-2"
        >
          <span className="text-status-critical">{deployment.error}</span>
        </CodeBlock>
      ) : null}
    </header>
  );
}

function Details({ deployment }: { deployment: Deployment }) {
  const now = useNow();
  return (
    <Section title="Details">
      <div className="grid gap-x-12 md:grid-cols-2">
        <Properties>
          <Property label="Builder">
            {deployment.resolvedBuilder ?? <Dash />}
          </Property>
          <Property label="Image">
            {deployment.imageTag ? (
              <CopyInline
                value={deployment.imageTag}
                className="font-mono text-xs"
              >
                {deployment.imageTag}
              </CopyInline>
            ) : (
              <Dash />
            )}
          </Property>
          <Property label="Digest">
            {deployment.imageDigest ? (
              <CopyInline
                value={deployment.imageDigest}
                className="font-mono text-xs"
              >
                {deployment.imageDigest.replace(/^sha256:/, "").slice(0, 16)}
              </CopyInline>
            ) : (
              <Dash />
            )}
          </Property>
          <Property label="Size">
            <span className="tabular-nums">
              {bytes(deployment.imageSizeBytes)}
            </span>
          </Property>
          <Property label="Container">
            {deployment.containerId ? (
              <CopyInline
                value={deployment.containerId}
                className="font-mono text-xs"
              >
                {deployment.containerId.slice(0, 12)}
              </CopyInline>
            ) : (
              <Dash />
            )}
          </Property>
        </Properties>
        <Properties>
          <Property label="Created">
            <When iso={deployment.createdAt} now={now} />
          </Property>
          <Property label="Started">
            <When iso={deployment.startedAt} now={now} />
          </Property>
          <Property label="Ready">
            <When iso={deployment.readyAt} now={now} />
          </Property>
          <Property label="Stopped">
            <When iso={deployment.stoppedAt} now={now} />
          </Property>
          <Property label="Hostname">
            <CopyInline
              value={deployment.hostname}
              className="font-mono text-xs"
            >
              {deployment.hostname}
            </CopyInline>
          </Property>
        </Properties>
      </div>
    </Section>
  );
}

type LogTab = "build" | "runtime";

function Logs({
  deployment,
  siteId,
  site,
}: {
  deployment: Deployment;
  siteId: string;
  site: string;
}) {
  const url = useUrlState();
  const runtime = hasRuntime(deployment);
  const tab: LogTab =
    runtime && url.get("log") === "runtime" ? "runtime" : "build";
  const sha = shortSha(deployment.gitSha);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <FilterTabs<LogTab>
          value={tab}
          onChange={(value) =>
            url.set({ log: value === "build" ? null : value })
          }
          options={[
            { value: "build", label: "Build log" },
            { value: "runtime", label: "Runtime logs", disabled: !runtime },
          ]}
        />
        <div className="h-px flex-1 bg-border" />
        {runtime ? (
          <Link
            href={`${resourceTabHref(siteId, "console") ?? "#"}?deployment=${deployment.id}`}
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            Console
          </Link>
        ) : null}
      </div>
      {tab === "build" ? (
        <LogViewer
          key="build"
          source={buildLogSource(siteId, deployment.id)}
          sourceKey={`build:${deployment.id}`}
          label={`build ${sha}`}
          outline
          failed={deployment.status === "failed"}
          fileName={`${site}-${sha}-build`}
          onEnd={() => {
            deploymentQuery.invalidate(deployment.id);
            siteDeploymentsQuery.invalidate();
          }}
        />
      ) : (
        <LogViewer
          key="runtime"
          source={runtimeLogSource(siteId, {
            deploymentId: deployment.id,
            tail: 500,
          })}
          sourceKey={`runtime:${deployment.id}`}
          label={`runtime ${sha}`}
          levels
          pausable
          fileName={`${site}-${sha}-runtime`}
        />
      )}
    </div>
  );
}

function PageSkeleton() {
  return (
    <ConsolePage className="gap-8">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-9 w-96 max-w-full" />
        <Skeleton className="h-3 w-[30rem] max-w-full" />
      </div>
      <Skeleton className="h-[60vh] min-h-80 w-full rounded-sm" />
    </ConsolePage>
  );
}

/** One deployment of a site: what it is, what can be done to it, and its logs. */
export function DeploymentPage({
  siteId,
  deploymentId,
}: {
  siteId: string;
  deploymentId: string;
}) {
  const site = parseResourceId(siteId)?.names[0] ?? "";
  const fromImport = useUrlState().get("import") === "1";
  const cached = deploymentQuery.snapshot(deploymentId).data;
  // Polled fast while the run is open so the status in the header moves with
  // the log, slowly after.
  const result = useQuery(deploymentQuery, deploymentId, {
    intervalMs: cached && isOpenDeployment(cached.status) ? 3_000 : 30_000,
  });
  const deployment = result.data;

  if (!deployment) {
    if (result.status === 404) {
      return (
        <ConsolePage className="gap-3">
          <h1 className="font-calistoga text-3xl text-accent-strong">
            Deployment {deploymentId.slice(0, 8)}
          </h1>
          <p className="text-sm text-muted-foreground">Not found</p>
        </ConsolePage>
      );
    }
    if (result.error) {
      return (
        <ConsolePage>
          <LoadFailure
            error={result.error}
            unreachable={result.unreachable}
            onRetry={() => void result.reload()}
          />
        </ConsolePage>
      );
    }
    return <PageSkeleton />;
  }

  return (
    <ConsolePage className="gap-8">
      <Header deployment={deployment} siteId={siteId} site={site} />
      {fromImport && deployment.status === "ready" ? (
        <LiveMoment deployment={deployment} siteId={siteId} />
      ) : null}
      <Logs deployment={deployment} siteId={siteId} site={site} />
      <Details deployment={deployment} />
    </ConsolePage>
  );
}
