"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  formatResourceId,
  type ParsedResourceId,
  parseResourceId,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { ScopeTabs } from "@/components/console/scope-tabs";
import { useNow } from "@/components/console/use-now";
import { SettingsTab } from "@/components/product/settings";
import { JobRunsTab } from "@/components/scheduler/job-runs";
import { SiteConsoleTab } from "@/components/site/console-tab";
import { SiteLogsTab } from "@/components/site/logs-tab";
import { shortAge } from "@/lib/console/format";
import type { ResourceTab } from "@/lib/console/routes";
import { platform } from "@/lib/platform";
import { deletedResourcesQuery, resourceQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { ResourceMenu } from "./delete-resource";
import {
  ResourceEditProvider,
  refreshAfterWrite,
  useResourceEdit,
  useTrackedOperation,
} from "./edit-context";
import { ConflictLine, OperationLine, ResourceTitle } from "./header";
import { JsonTab } from "./json-tab";
import { OverviewTab } from "./overview";
import { ReferencesTab } from "./references";
import { SecretVersionsTab } from "./secret";
import { SiteDeploymentsTab } from "./site-deployments";
import {
  AccessTab,
  ActivityTab,
  ConnectionTab,
  DomainsTab,
  KeysTab,
  SecretsTab,
  SlotsTab,
} from "./type-tabs";
import { writerFor } from "./writers";

function FrameSkeleton() {
  return (
    <ConsolePage className="gap-8">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-3 w-[28rem] max-w-full" />
      </div>
      <div className="grid gap-x-12 gap-y-2.5 md:grid-cols-2">
        {Array.from({ length: 10 }, (_, index) => (
          <Skeleton key={index} className="h-6" />
        ))}
      </div>
    </ConsolePage>
  );
}

function deletedText(age: string): string {
  return age === "now" ? "Deleted now" : `Deleted ${age} ago`;
}

function Missing({ id }: { id: ParsedResourceId }) {
  const formatted = formatResourceId(id);
  const deleted = useQuery(deletedResourcesQuery, id.group);
  const tracked = useTrackedOperation();
  const now = useNow();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const entry = deleted.data?.find((resource) => resource.id === formatted);
  const topLevel = id.names.length === 1;

  const recover = async () => {
    setPending(true);
    setFailure(null);
    try {
      const result = await platform.writes.recover(formatted);
      deletedResourcesQuery.invalidate(id.group);
      // An accepted recover keeps this view, with its progress, until the
      // operation ends; the tracker refetches the resource then.
      if (result.kind === "accepted") tracked.track(result.operation);
      else refreshAfterWrite(formatted);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <ConsolePage className="gap-8">
      <ResourceTitle
        id={id}
        resource={null}
        meta={
          deleted.loading ? (
            <Skeleton className="h-3 w-48" />
          ) : entry ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-sans text-[13px]">
              <span className="text-status-critical">
                {deletedText(shortAge(entry.systemData.lastModifiedAt, now))}
              </span>
              <span aria-hidden className="text-border">
                ·
              </span>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                by {entry.systemData.lastModifiedBy}
              </span>
              {topLevel ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-1"
                  disabled={pending || tracked.operation !== null}
                  onClick={() => void recover()}
                >
                  <RotateCcw />
                  Recover
                </Button>
              ) : null}
            </span>
          ) : (
            <span className="font-sans text-[13px] text-muted-foreground">
              Not found
            </span>
          )
        }
      >
        {tracked.operation ? (
          <OperationLine
            operation={tracked.operation}
            onDismiss={tracked.dismiss}
          />
        ) : null}
        {failure ? (
          <p role="alert" className="text-xs text-status-critical">
            {failure}
          </p>
        ) : null}
      </ResourceTitle>
    </ConsolePage>
  );
}

function FrameHeader({ id }: { id: ParsedResourceId }) {
  const { resource, conflict, reload, operation, dismissOperation } =
    useResourceEdit();
  return (
    <ResourceTitle id={id} resource={resource} actions={<ResourceMenu />}>
      {conflict ? (
        <ConflictLine paths={conflict.paths} onReload={() => void reload()} />
      ) : null}
      {operation ? (
        <OperationLine operation={operation} onDismiss={dismissOperation} />
      ) : null}
    </ResourceTitle>
  );
}

function TabBody({ id, tab }: { id: ParsedResourceId; tab: ResourceTab }) {
  const { resource } = useResourceEdit();
  switch (tab) {
    case "overview":
      return <OverviewTab />;
    case "deployments":
      return <SiteDeploymentsTab resource={resource} />;
    case "logs":
      return <SiteLogsTab resource={resource} />;
    case "console":
      return <SiteConsoleTab resource={resource} />;
    case "settings":
      return <SettingsTab id={id} />;
    case "domains":
      return <DomainsTab resource={resource} />;
    case "slots":
      return <SlotsTab resource={resource} />;
    case "connection":
      return <ConnectionTab resource={resource} />;
    case "secrets":
      return <SecretsTab resource={resource} />;
    case "keys":
      return <KeysTab resource={resource} />;
    case "versions":
      return <SecretVersionsTab resource={resource} />;
    case "runs":
      return <JobRunsTab jobId={resource.id} />;
    case "references":
      return <ReferencesTab id={resource.id} />;
    case "activity":
      return <ActivityTab id={resource.id} />;
    case "access":
      return <AccessTab />;
    case "json":
      return <JsonTab />;
  }
}

/**
 * Every resource's page: the title and meta row, then the tab the route
 * names. Not polled: the etag an edit sends must be the one on screen, so a
 * write made elsewhere surfaces as a conflict instead of being absorbed.
 */
export function ResourceFrame({ id, tab }: { id: string; tab: ResourceTab }) {
  const parsed = parseResourceId(id);
  const result = useQuery(resourceQuery, id);
  const resource = result.data?.data ?? null;
  const writer = useMemo(
    () => (resource ? writerFor(resource) : null),
    [resource],
  );

  if (!parsed) return null;
  if (!result.data || !resource) {
    if (result.status === 404) return <Missing id={parsed} />;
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
    return <FrameSkeleton />;
  }

  return (
    <ResourceEditProvider
      resource={resource}
      etag={result.data.etag ?? resource.etag}
      writer={writer}
    >
      <ConsolePage className="gap-8">
        <div className="flex flex-col gap-5">
          <FrameHeader id={parsed} />
          <ScopeTabs />
        </div>
        <TabBody id={parsed} tab={tab} />
      </ConsolePage>
    </ResourceEditProvider>
  );
}
