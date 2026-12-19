"use client";

import { describeUserAgent } from "@repo/auth-ui/user-agent";
import { errorMessage } from "@repo/cloud-ui/api-error";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  MetaDot,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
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
import type { DirectoryActivity } from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { OwnerOnly } from "@/components/gates";
import {
  Age,
  Dot,
  HeadCell,
  ShowMore,
  TableSkeleton,
} from "@/components/parts";
import { ACTIVITY_PAGE, directoryApi } from "@/lib/directory-api";
import { DAY_MS } from "@/lib/format";

const SORT_KEYS = ["time", "user"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "time", desc: true };
const ROW =
  "grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.4fr)_4rem_minmax(0,1.2fr)_minmax(0,1fr)_4.5rem_4rem]";

function who(row: DirectoryActivity): string {
  return row.username ?? row.email;
}

interface Log {
  rows: DirectoryActivity[];
  done: boolean;
}

function useActivityLog() {
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const load = useCallback(async (before?: string) => {
    setPending(true);
    setError(null);
    try {
      const page = await directoryApi.activity({ before });
      setLog((current) => ({
        rows: before && current ? [...current.rows, ...page] : page,
        done: page.length < ACTIVITY_PAGE,
      }));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const more = () => {
    const oldest = log?.rows.at(-1);
    if (oldest) void load(oldest.createdAt);
  };
  return { log, error, pending, reload: () => load(), more };
}

function SignIns() {
  const { log, error, pending, reload, more } = useActivityLog();
  const now = useNow(60_000);
  const url = useUrlState();
  const query = url.get("q");
  const realms = url.getAll("realm");
  const states = url.getAll("state");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);

  const rows = log?.rows ?? [];
  const filtered = rows.filter(
    (row) =>
      (realms.length === 0 || realms.includes(row.realm)) &&
      (states.length === 0 ||
        states.includes(row.active ? "active" : "ended")) &&
      matchesQuery(query, [
        row.username,
        row.email,
        row.ipAddress,
        describeUserAgent(row.userAgent).label,
      ]),
  );
  const sorted = sortRows(filtered, sort, (row, key) =>
    key === "time" ? Date.parse(row.createdAt) : who(row).toLowerCase(),
  );
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["time"])) });
  const since = now - DAY_MS;
  const lastDay = rows.filter(
    (row) => Date.parse(row.createdAt) >= since,
  ).length;
  const count = (test: (row: DirectoryActivity) => boolean) =>
    rows.filter(test).length;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Sign-ins"
        meta={
          log ? (
            <>
              <span>{lastDay} in 24h</span>
              <MetaDot />
              <span>{count((row) => row.active)} active</span>
              <MetaDot />
              <span>{rows.length} loaded</span>
            </>
          ) : null
        }
      />
      {!log && error ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : (
        <FilterBar
          primary
          query={query}
          onQueryChange={(value) => url.set({ q: value })}
          placeholder="Search user, IP, device"
          shown={log ? filtered.length : undefined}
          total={log ? rows.length : undefined}
          facets={[
            {
              key: "realm",
              label: "Realm",
              options: (["cloud", "public"] as const).map((realm) => ({
                value: realm,
                label: realm === "cloud" ? "Cloud" : "Public",
                hint: count((row) => row.realm === realm),
              })),
              selected: realms,
              onChange: (value) => url.set({ realm: value }),
            },
            {
              key: "state",
              label: "Session",
              options: [
                {
                  value: "active",
                  label: "Active",
                  icon: <Dot tone="good" />,
                  hint: count((row) => row.active),
                },
                {
                  value: "ended",
                  label: "Ended",
                  icon: <Dot tone="muted" />,
                  hint: count((row) => !row.active),
                },
              ],
              selected: states,
              onChange: (value) => url.set({ state: value }),
            },
          ]}
        />
      )}
      {!log ? (
        error ? null : (
          <TableSkeleton
            row={ROW}
            columns={[
              "ml-auto w-6",
              "hidden md:block w-24",
              "hidden md:block w-20",
              "hidden md:block w-10",
              "hidden md:block w-6",
            ]}
            rows={14}
          />
        )
      ) : filtered.length === 0 ? (
        <EmptyLine
          label={rows.length === 0 ? "No sign-ins" : "No matching sign-ins"}
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <SortHeader column="user" sort={sort} onSort={onSort}>
              Account
            </SortHeader>
            <HeadCell className="hidden md:block">Realm</HeadCell>
            <HeadCell className="hidden md:block">Device</HeadCell>
            <HeadCell className="hidden md:block">IP</HeadCell>
            <HeadCell className="hidden md:block">Session</HeadCell>
            <SortHeader column="time" sort={sort} onSort={onSort} align="end">
              When
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((row) => (
              <li key={row.sessionId} className={TABLE_ROW}>
                <div className={cn(ROW, "min-h-9 py-1.5 md:py-0")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot tone={row.active ? "good" : "muted"} />
                    <span className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-2">
                      <Link
                        href={`/users/${encodeURIComponent(row.userId)}/sessions`}
                        className={ROW_LINK}
                      >
                        {who(row)}
                      </Link>
                      {row.username ? (
                        <span className="hidden truncate text-xs text-muted-foreground lg:inline">
                          {row.email}
                        </span>
                      ) : null}
                      <span className="truncate text-xs text-muted-foreground md:hidden">
                        {describeUserAgent(row.userAgent).label} ·{" "}
                        {row.ipAddress ?? "—"}
                      </span>
                    </span>
                  </span>
                  <span className="hidden text-[13px] text-foreground md:block">
                    {row.realm}
                  </span>
                  <span className="hidden truncate text-[13px] text-foreground md:block">
                    {describeUserAgent(row.userAgent).label}
                  </span>
                  <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                    {row.ipAddress ?? "—"}
                  </span>
                  <span
                    className={cn(
                      "hidden text-xs md:block",
                      row.active ? "text-status-good" : "text-muted-foreground",
                    )}
                  >
                    {row.active ? "active" : "ended"}
                  </span>
                  <Age
                    value={row.createdAt}
                    className="text-right text-xs text-muted-foreground"
                  />
                </div>
              </li>
            ))}
          </ul>
          {error ? (
            <p role="alert" className="pt-3 text-xs text-status-critical">
              {error}
            </p>
          ) : null}
          {log.done ? null : (
            <ShowMore
              remaining={null}
              step={ACTIVITY_PAGE}
              pending={pending}
              label={pending ? "Loading…" : `Load ${ACTIVITY_PAGE} older`}
              onMore={more}
            />
          )}
        </div>
      )}
    </ConsolePage>
  );
}

export default function ActivityPage() {
  return (
    <OwnerOnly title="Sign-ins">
      <SignIns />
    </OwnerOnly>
  );
}
