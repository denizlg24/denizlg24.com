"use client";

import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Stat, StatGroup, type StatTone } from "@repo/ui/stat";
import { cn } from "@repo/ui/utils";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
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
  type AttentionItem,
  type AttentionKind,
  buildAttention,
} from "@/lib/console/attention";
import {
  buildMatrix,
  expiringSecrets,
  summarizeGroups,
} from "@/lib/console/estate";
import { shortAge } from "@/lib/console/format";
import { resourceHref } from "@/lib/console/routes";
import { matchesQuery } from "@/lib/console/search";
import {
  ALL,
  activityQuery,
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

const KIND_LABEL: Record<AttentionKind, string> = {
  failed: "Failed resource",
  operation: "Failed operation",
  secret: "Expiring secret",
};

function AttentionRow({ item, now }: { item: AttentionItem; now: number }) {
  const href = resourceHref(item.resourceId);
  const reason = (
    <>
      <span className="sr-only">{KIND_LABEL[item.kind]}: </span>
      {item.reason}
      {item.kind === "secret" ? ` ${shortAge(item.at, now)}` : null}
    </>
  );
  const content: ReactNode = (
    <>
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
        <span className="truncate text-[13px] font-medium text-accent-strong">
          {item.name}
        </span>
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
      <time
        dateTime={item.at}
        className="text-right text-xs tabular-nums text-muted-foreground"
      >
        {item.kind === "secret" ? null : shortAge(item.at, now)}
      </time>
    </>
  );
  const className =
    "grid grid-cols-[0.375rem_minmax(0,1fr)_3rem] items-center gap-x-3 py-2 md:grid-cols-[0.375rem_minmax(0,16rem)_minmax(0,1fr)_3.5rem] md:gap-x-4";
  return (
    <li>
      {href ? (
        <Link
          href={href}
          className={cn(
            className,
            "-mx-2 rounded-md px-2 transition-colors hover:bg-surface/70 focus-visible:bg-surface/70 focus-visible:outline-none",
          )}
        >
          {content}
        </Link>
      ) : (
        <div className={className}>{content}</div>
      )}
    </li>
  );
}

function Attention({ items, now }: { items: AttentionItem[]; now: number }) {
  const url = useUrlState();
  const query = url.get("aq");
  const kinds = url.getAll("akind");
  if (items.length === 0) return null;
  const present = (["failed", "operation", "secret"] as const).filter((kind) =>
    items.some((item) => item.kind === kind),
  );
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
            <AttentionRow key={item.key} item={item} now={now} />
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
  const attention = buildAttention({
    resources,
    secrets: secrets.data ?? [],
    operations: operations.data?.recent ?? [],
    now,
  });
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

      {ready ? <Attention items={attention} now={now} /> : null}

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
