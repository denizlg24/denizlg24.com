"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, LoadFailure, TABLE_ROW } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { SortHeader } from "@repo/console/sort-header";
import { useNow } from "@repo/console/use-now";
import { useUrlState } from "@repo/console/use-url-state";
import type {
  ObservabilitySilence,
  ObservabilitySilenceStatus,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Loader2, Plus, RotateCcw } from "lucide-react";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { Dot, type Tone } from "@/components/marks";
import { isNotConfigured, NotConfigured } from "@/components/observability";
import { api, errorMessage } from "@/lib/api";
import {
  formatMatcher,
  formatSpan,
  NEW_SILENCE_PATH,
  silencedAlerts,
  silenceHref,
} from "@/lib/observability";
import { ALL, alertsQuery, silencesQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const SORT_KEYS = ["status", "ends", "starts", "matches"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "status", desc: false };

const STATUS_TONE: Record<ObservabilitySilenceStatus, Tone> = {
  active: "info",
  pending: "warning",
  expired: "muted",
};
const STATUS_LABEL: Record<ObservabilitySilenceStatus, string> = {
  active: "Active",
  pending: "Pending",
  expired: "Expired",
};
const STATUS_RANK: Record<ObservabilitySilenceStatus, number> = {
  active: 0,
  pending: 1,
  expired: 2,
};
const ARM_MS = 4_000;

const ROW =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_4.5rem_7rem_6rem]";

function Timing({
  silence,
  now,
}: {
  silence: ObservabilitySilence;
  now: number;
}) {
  const starts = Date.parse(silence.startsAt);
  const ends = Date.parse(silence.endsAt);
  const text =
    silence.status === "expired"
      ? `ended ${formatSpan(now - ends)} ago`
      : silence.status === "pending"
        ? `starts in ${formatSpan(starts - now)}`
        : `ends in ${formatSpan(ends - now)}`;
  return (
    <span
      title={`${new Date(starts).toLocaleString()} → ${new Date(ends).toLocaleString()}`}
      className="text-xs text-muted-foreground tabular-nums"
    >
      {text}
    </span>
  );
}

function SilencesList() {
  const url = useUrlState();
  const now = useNow(30_000);
  const silences = useQuery(silencesQuery, ALL, { intervalMs: 30_000 });
  const alerts = useQuery(alertsQuery, ALL, { intervalMs: 15_000 });
  const [armed, setArmed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  if (!silences.data) {
    if (isNotConfigured(silences)) {
      return <NotConfigured service="Alertmanager" message={silences.error} />;
    }
    if (silences.loading) return <Skeleton className="h-64 w-full" />;
    return (
      <LoadFailure
        error={silences.error}
        onRetry={() => void silences.reload()}
      />
    );
  }

  const alertList = alerts.data?.alerts ?? [];
  const rows = silences.data.silences.map((silence) => ({
    silence,
    matches: silencedAlerts(silence, alertList).length,
  }));
  const query = url.get("q");
  const statuses = url.getAll("status");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const filtered = rows.filter(
    ({ silence }) =>
      (statuses.length === 0 || statuses.includes(silence.status)) &&
      matchesQuery(query, [
        silence.id,
        silence.comment,
        silence.createdBy,
        ...silence.matchers.map(formatMatcher),
      ]),
  );
  const sorted = sortRows(filtered, sort, (row, key) => {
    switch (key) {
      case "status":
        return (
          STATUS_RANK[row.silence.status] * 1e13 +
          Date.parse(row.silence.endsAt)
        );
      case "ends":
        return Date.parse(row.silence.endsAt);
      case "starts":
        return Date.parse(row.silence.startsAt);
      case "matches":
        return row.matches;
    }
  });
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["matches"])) });

  const expire = async (silence: ObservabilitySilence) => {
    if (armed !== silence.id) {
      setArmed(silence.id);
      return;
    }
    setArmed(null);
    setBusy(silence.id);
    setFailure(null);
    try {
      await api.observability.expireSilence(silence.id);
      await Promise.all([
        silencesQuery.load(ALL, true),
        alertsQuery.load(ALL, true),
      ]);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search matchers, comments, ids"
        shown={filtered.length}
        total={rows.length}
        facets={[
          {
            key: "status",
            label: "Status",
            options: (["active", "pending", "expired"] as const).map(
              (status) => ({
                value: status,
                label: STATUS_LABEL[status],
                icon: <Dot tone={STATUS_TONE[status]} />,
                hint: rows.filter((row) => row.silence.status === status)
                  .length,
              }),
            ),
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
        ]}
      >
        <span className="flex-1" />
        <Button asChild size="sm" variant="outline">
          <Link href={NEW_SILENCE_PATH}>
            <Plus />
            New silence
          </Link>
        </Button>
      </FilterBar>

      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}

      {sorted.length === 0 ? (
        <EmptyLine label={rows.length === 0 ? "No silences" : "No matches"} />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="status" sort={sort} onSort={onSort}>
              Silence
            </SortHeader>
            <SortHeader
              column="matches"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Alerts
            </SortHeader>
            <SortHeader
              column="ends"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Ends
            </SortHeader>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map(({ silence, matches }) => (
              <li key={silence.id} className={TABLE_ROW}>
                <div className={cn(ROW, "py-2")}>
                  <span className="flex min-w-0 items-start gap-2.5">
                    <Dot
                      tone={STATUS_TONE[silence.status]}
                      className="mt-1.5"
                    />
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="flex min-w-0 flex-wrap gap-1">
                        {silence.matchers.map((matcher) => (
                          <code
                            key={formatMatcher(matcher)}
                            className="max-w-full truncate rounded-sm bg-surface/70 px-1.5 font-mono text-[11px] leading-5 text-accent-strong dark:bg-surface"
                          >
                            {formatMatcher(matcher)}
                          </code>
                        ))}
                      </span>
                      <span className="flex min-w-0 items-baseline gap-2 text-xs">
                        <span className="truncate text-accent-strong">
                          {silence.comment}
                        </span>
                        <span className="shrink-0 text-muted-foreground">
                          {silence.createdBy}
                        </span>
                      </span>
                      <span className="md:hidden">
                        <Timing silence={silence} now={now} />
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn(
                      "hidden text-right font-mono text-xs tabular-nums md:block",
                      matches > 0
                        ? "text-accent-strong"
                        : "text-muted-foreground",
                    )}
                  >
                    {matches}
                  </span>
                  <span className="hidden md:block">
                    <Timing silence={silence} now={now} />
                  </span>
                  <span className="flex justify-end">
                    {silence.status === "expired" ? (
                      <Link
                        href={silenceHref(silence.matchers, silence.comment)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
                      >
                        <RotateCcw className="size-3.5" />
                        Recreate
                      </Link>
                    ) : (
                      <Button
                        size="sm"
                        variant={armed === silence.id ? "destructive" : "ghost"}
                        disabled={busy === silence.id}
                        onClick={() => void expire(silence)}
                      >
                        {busy === silence.id ? (
                          <Loader2 className="animate-spin" />
                        ) : null}
                        {armed === silence.id ? "Confirm" : "Expire"}
                      </Button>
                    )}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function SilencesPage() {
  return (
    <Suspense>
      <SilencesList />
    </Suspense>
  );
}
