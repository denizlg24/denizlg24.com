"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import type { Resource } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Stat, StatGroup, type StatTone } from "@repo/ui/stat";
import { cn } from "@repo/ui/utils";
import { ArrowRight, KeyRound, Loader2, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import {
  ActivityList,
  ActivitySkeleton,
  useActivityFilters,
} from "@/components/console/activity-list";
import { FilterBar } from "@/components/console/filter-bar";
import { GroupMatrix, MatrixSkeleton } from "@/components/console/group-matrix";
import { ConsolePage, LoadFailure } from "@/components/console/page";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import {
  refreshAfterWrite,
  useTrackedOperation,
} from "@/components/resource/edit-context";
import {
  buildAttention,
  type ConsoleAttentionItem,
  withDeploymentAttention,
} from "@/lib/console/attention";
import {
  buildMatrix,
  expiringSecrets,
  summarizeGroups,
} from "@/lib/console/estate";
import { shortAge } from "@/lib/console/format";
import {
  deploymentHref,
  resourceHref,
  resourceTabHref,
} from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import { platform } from "@/lib/platform";
import {
  ALL,
  activityQuery,
  deploymentsFeedQuery,
  estateQuery,
  groupsQuery,
  operationsQuery,
  secretsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

const MATRIX_EXCERPT = 8;
const RECENT_LIMIT = 15;

function Figure({
  label,
  value,
  href,
  tone,
}: {
  label: string;
  value: number;
  href?: string;
  tone?: StatTone;
}) {
  const stat = <Stat label={label} value={value} tone={tone} />;
  if (!href) return stat;
  return (
    <Link
      href={href}
      className="-m-2 rounded-md p-2 transition-colors hover:bg-surface/70 focus-visible:bg-surface/70 focus-visible:outline-none"
    >
      {stat}
    </Link>
  );
}

function FiguresSkeleton() {
  return (
    <StatGroup>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <Skeleton className="h-2.5 w-14" />
          <Skeleton className="h-6 w-10" />
        </div>
      ))}
    </StatGroup>
  );
}

const KIND_LABEL: Record<ConsoleAttentionItem["kind"], string> = {
  failed: "Failed resource",
  deployment: "Failed deployment",
  operation: "Failed operation",
  secret: "Expiring secret",
};

/**
 * The one inline fix a row offers. Retry re-sends the failed resource's
 * desired state as a PUT, the API's way to resume a failed create or update;
 * Rotate opens the secret's new-version composer.
 */
function AttentionAction({
  item,
  resource,
}: {
  item: ConsoleAttentionItem;
  resource: Resource | null;
}) {
  const tracked = useTrackedOperation();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (item.kind === "secret") {
    const href = resourceTabHref(item.resourceId, "versions");
    return href ? (
      <Button variant="outline" size="sm" asChild>
        <Link href={`${href}?compose=1`}>
          <KeyRound />
          Rotate
        </Link>
      </Button>
    ) : null;
  }
  if (item.kind !== "failed" || !resource) return null;
  const operation = tracked.operation;
  const open =
    operation?.status === "Accepted" || operation?.status === "Running";

  const retry = async () => {
    setPending(true);
    setFailure(null);
    try {
      const result = await platform.writes.put(
        resource.id,
        { tags: resource.tags, properties: resource.properties },
        { ifMatch: resource.etag },
      );
      if (result.kind === "accepted") tracked.track(result.operation);
      else refreshAfterWrite(resource.id);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="flex items-center gap-2">
      {failure ? (
        <span
          role="alert"
          title={failure}
          className="hidden max-w-48 truncate text-xs text-status-critical md:inline"
        >
          {failure}
        </span>
      ) : operation && !open ? (
        <span className="text-xs text-muted-foreground">
          {operation.status}
        </span>
      ) : null}
      <Button
        variant="outline"
        size="sm"
        disabled={pending || open}
        onClick={() => void retry()}
      >
        {pending || open ? <Loader2 className="animate-spin" /> : <RotateCcw />}
        Retry
      </Button>
    </span>
  );
}

function AttentionRow({
  item,
  resource,
  now,
}: {
  item: ConsoleAttentionItem;
  resource: Resource | null;
  now: number;
}) {
  const href =
    item.kind === "deployment"
      ? deploymentHref(item.resourceId, item.deploymentId)
      : resourceHref(item.resourceId);
  const reason = (
    <>
      <span className="sr-only">{KIND_LABEL[item.kind]}: </span>
      {item.reason}
      {item.kind === "secret" ? ` ${shortAge(item.at, now)}` : null}
    </>
  );
  return (
    <li className="relative -mx-2 px-2 transition-colors hover:bg-surface/70 has-[a:focus-visible]:bg-surface/70">
      <div className="grid grid-cols-[0.375rem_minmax(0,1fr)_auto_3rem] items-center gap-x-3 py-2 md:grid-cols-[0.375rem_minmax(0,16rem)_minmax(0,1fr)_auto_3.5rem] md:gap-x-4">
        <span
          aria-hidden
          className={cn(
            "size-1.5 self-start rounded-full mt-[7px]",
            item.severity === "critical"
              ? "bg-status-critical"
              : "bg-status-warning",
          )}
        />
        <span className="flex min-w-0 flex-col">
          {href ? (
            <Link
              href={href}
              className="truncate text-[13px] font-medium text-accent-strong after:absolute after:inset-0 focus-visible:outline-none"
            >
              {item.name}
            </Link>
          ) : (
            <span className="truncate text-[13px] font-medium text-accent-strong">
              {item.name}
            </span>
          )}
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {item.group ?? "—"}
          </span>
          <span className="truncate text-xs text-foreground md:hidden">
            {reason}
          </span>
        </span>
        <span className="hidden min-w-0 truncate text-[13px] text-foreground md:block">
          {reason}
        </span>
        <span className="relative z-10 flex justify-end">
          <AttentionAction item={item} resource={resource} />
        </span>
        <time
          dateTime={item.at}
          className="text-right text-xs tabular-nums text-muted-foreground"
        >
          {item.kind === "secret" ? null : shortAge(item.at, now)}
        </time>
      </div>
    </li>
  );
}

function Attention({
  items,
  resources,
  now,
}: {
  items: ConsoleAttentionItem[];
  resources: readonly Resource[];
  now: number;
}) {
  const url = useUrlState();
  const query = url.get("aq");
  const kinds = url.getAll("akind");
  if (items.length === 0) return null;
  const present = (
    ["failed", "deployment", "operation", "secret"] as const
  ).filter((kind) => items.some((item) => item.kind === kind));
  const shown = items.filter(
    (item) =>
      (kinds.length === 0 || kinds.includes(item.kind)) &&
      matchesQuery(query, [item.name, item.group, item.reason]),
  );

  return (
    <Section title="Attention" count={items.length}>
      <FilterBar
        compact
        query={query}
        onQueryChange={(value) => url.set({ aq: value })}
        placeholder="Filter attention"
        shown={shown.length}
        total={items.length}
        facets={[
          {
            key: "kind",
            label: "Kind",
            options: present.map((kind) => ({
              value: kind,
              label: KIND_LABEL[kind],
              hint: items.filter((item) => item.kind === kind).length,
            })),
            selected: kinds,
            onChange: (value) => url.set({ akind: value }),
          },
        ]}
      />
      {shown.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">No matches</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {shown.map((item) => (
            <AttentionRow
              key={item.key}
              item={item}
              resource={
                resources.find((resource) => resource.id === item.resourceId) ??
                null
              }
              now={now}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

function Recent() {
  const activity = useQuery(activityQuery, ALL, { intervalMs: 30_000 });
  const entries = activity.data ?? [];
  const { query, setQuery, facets, filtered } = useActivityFilters(
    entries,
    "r",
    true,
  );
  const shown = filtered.slice(0, RECENT_LIMIT);

  return (
    <Section title="Recent">
      {activity.data ? (
        <>
          <FilterBar
            compact
            query={query}
            onQueryChange={setQuery}
            placeholder="Filter activity"
            facets={facets}
            shown={shown.length}
            total={filtered.length}
          />
          {shown.length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">
              {entries.length === 0 ? "—" : "No matches"}
            </p>
          ) : (
            <ActivityList entries={shown} />
          )}
        </>
      ) : activity.error ? (
        <p className="text-xs text-status-critical">{activity.error}</p>
      ) : (
        <ActivitySkeleton rows={10} />
      )}
    </Section>
  );
}

export function Overview() {
  const now = useNow();
  const groups = useQuery(groupsQuery, ALL, { intervalMs: 60_000 });
  const estate = useQuery(estateQuery, ALL, { intervalMs: 30_000 });
  const secrets = useQuery(secretsQuery, ALL, { intervalMs: 60_000 });
  const operations = useQuery(operationsQuery, ALL);
  const deployments = useQuery(deploymentsFeedQuery, ALL, {
    intervalMs: 60_000,
  });

  const ready = groups.data && estate.data;
  if (!ready && (groups.error || estate.error)) {
    return (
      <ConsolePage>
        <LoadFailure
          error={groups.error ?? estate.error}
          unreachable={groups.unreachable || estate.unreachable}
          onRetry={() => {
            void groups.reload();
            void estate.reload();
          }}
        />
      </ConsolePage>
    );
  }

  const resources = estate.data ?? [];
  const summaries = summarizeGroups(groups.data ?? [], resources);
  const failed = resources.filter(
    (resource) => resource.provisioningState === "Failed",
  ).length;
  const sites = resources.filter(
    (resource) => resource.type === "Deniz.Web/sites",
  ).length;
  const expiring = expiringSecrets(secrets.data ?? [], now).length;
  const running = operations.data?.running.length ?? 0;
  const attention = withDeploymentAttention(
    buildAttention({
      resources,
      secrets: secrets.data ?? [],
      operations: operations.data?.recent ?? [],
      now,
    }),
    deployments.data ?? [],
    now,
  );
  const matrix = buildMatrix(summaries, "recent");
  const excerpt = {
    ...matrix,
    rows: matrix.rows.slice(0, MATRIX_EXCERPT),
    other: [],
  };

  return (
    <ConsolePage>
      {ready ? (
        <StatGroup>
          <Figure label="Groups" value={summaries.length} href="/groups" />
          <Figure
            label="Resources"
            value={resources.length}
            href="/resources"
          />
          <Figure
            label="Sites"
            value={sites}
            href="/resources?type=Deniz.Web%2Fsites"
          />
          <Figure
            label="Failed"
            value={failed}
            tone={failed > 0 ? "critical" : "muted"}
            href={failed > 0 ? "/resources?state=Failed" : undefined}
          />
          <Figure
            label="Running"
            value={running}
            tone={running > 0 ? "warning" : "muted"}
            href={
              running > 0
                ? "/operations?status=Running&status=Accepted"
                : undefined
            }
          />
          <Figure
            label="Expiring ≤14d"
            value={expiring}
            tone={expiring > 0 ? "warning" : "muted"}
            href={expiring > 0 ? "/?akind=secret" : undefined}
          />
        </StatGroup>
      ) : (
        <FiguresSkeleton />
      )}

      {ready ? (
        <Attention items={attention} resources={resources} now={now} />
      ) : null}

      <Section
        title="Groups"
        actions={
          <Link
            href="/groups"
            className="flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-accent-strong"
          >
            All groups
            <ArrowRight className="size-3" />
          </Link>
        }
      >
        {ready ? <GroupMatrix matrix={excerpt} /> : <MatrixSkeleton />}
      </Section>

      <Recent />
    </ConsolePage>
  );
}
