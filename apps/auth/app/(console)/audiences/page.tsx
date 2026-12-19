"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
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
import { useUrlState } from "@repo/console/use-url-state";
import type { Audience } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Plus } from "lucide-react";
import Link from "next/link";
import { ACCESS_LABELS, MFA_LABELS } from "@/components/audience-parts";
import { OwnerOnly } from "@/components/gates";
import { HeadCell, TableSkeleton } from "@/components/parts";
import { audiencesApi } from "@/lib/audiences-api";

const SORT_KEYS = ["name", "people", "apps"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "name", desc: false };
const ROW =
  "grid grid-cols-[minmax(0,1fr)_4rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_7rem_5rem_8rem_minmax(0,1.2fr)]";

function sortValue(audience: Audience, key: SortKey) {
  switch (key) {
    case "name":
      return audience.name.toLowerCase();
    case "people":
      return audience.access === "open" ? null : audience.emails.length;
    case "apps":
      return audience.apps.length;
  }
}

function Audiences() {
  const { data, error, reload } = usePoll(audiencesApi.list, null);
  const url = useUrlState();
  const query = url.get("q");
  const access = url.getAll("access");
  const mfa = url.getAll("mfa");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const all = data ?? [];
  const filtered = all.filter(
    (audience) =>
      (access.length === 0 || access.includes(audience.access)) &&
      (mfa.length === 0 || mfa.includes(audience.mfa)) &&
      matchesQuery(query, [
        audience.name,
        ...audience.apps.map((app) => app.name),
        ...audience.emails,
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["people", "apps"])) });

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Audiences"
        meta={data ? <span>{all.length} shared rule sets</span> : null}
        actions={
          <Button asChild size="sm">
            <Link href="/audiences/new">
              <Plus />
              New audience
            </Link>
          </Button>
        }
      />
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton
          row={ROW}
          columns={[
            "ml-auto w-8",
            "hidden md:block w-10",
            "hidden md:block w-16",
            "hidden md:block w-28",
          ]}
          rows={4}
        />
      ) : all.length === 0 ? (
        <EmptyLine
          label="No audiences"
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/audiences/new">New audience</Link>
            </Button>
          }
        />
      ) : (
        <>
          <FilterBar
            primary
            query={query}
            onQueryChange={(value) => url.set({ q: value })}
            placeholder="Search name, app, email"
            shown={filtered.length}
            total={all.length}
            facets={[
              {
                key: "access",
                label: "Access",
                options: (["open", "emails"] as const).map((value) => ({
                  value,
                  label: ACCESS_LABELS[value],
                  hint: all.filter((audience) => audience.access === value)
                    .length,
                })),
                selected: access,
                onChange: (value) => url.set({ access: value }),
              },
              {
                key: "mfa",
                label: "Two-factor",
                options: (["optional", "required", "unenrolled"] as const).map(
                  (value) => ({
                    value,
                    label: MFA_LABELS[value],
                    hint: all.filter((audience) => audience.mfa === value)
                      .length,
                  }),
                ),
                selected: mfa,
                onChange: (value) => url.set({ mfa: value }),
              },
            ]}
          />
          {filtered.length === 0 ? (
            <EmptyLine label="No matching audiences" />
          ) : (
            <div className="flex flex-col">
              <div className={cn(ROW, "h-8 border-b")}>
                <SortHeader column="name" sort={sort} onSort={onSort}>
                  Name
                </SortHeader>
                <HeadCell className="hidden md:block">Access</HeadCell>
                <SortHeader
                  column="people"
                  sort={sort}
                  onSort={onSort}
                  align="end"
                >
                  People
                </SortHeader>
                <HeadCell className="hidden md:block">Two-factor</HeadCell>
                <SortHeader
                  column="apps"
                  sort={sort}
                  onSort={onSort}
                  className="hidden md:inline-flex"
                >
                  Apps
                </SortHeader>
              </div>
              <ul className="flex flex-col divide-y divide-border/60">
                {sorted.map((audience) => (
                  <li key={audience.id} className={TABLE_ROW}>
                    <div className={cn(ROW, "min-h-9 py-1.5 md:py-0")}>
                      <span className="flex min-w-0 flex-col">
                        <Link
                          href={`/audiences/${encodeURIComponent(audience.id)}`}
                          className={ROW_LINK}
                        >
                          {audience.name}
                        </Link>
                        <span className="truncate text-xs text-muted-foreground md:hidden">
                          {ACCESS_LABELS[audience.access]} · 2FA{" "}
                          {MFA_LABELS[audience.mfa].toLowerCase()}
                        </span>
                      </span>
                      <span className="hidden text-[13px] text-foreground md:block">
                        {ACCESS_LABELS[audience.access]}
                      </span>
                      <span className="text-right text-[13px] tabular-nums text-foreground">
                        {audience.access === "open"
                          ? "all"
                          : audience.emails.length}
                      </span>
                      <span className="hidden text-xs text-muted-foreground md:block">
                        {MFA_LABELS[audience.mfa]}
                      </span>
                      <span className="hidden truncate text-xs text-muted-foreground md:block">
                        {audience.apps.length
                          ? audience.apps.map((app) => app.name).join(", ")
                          : "—"}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </ConsolePage>
  );
}

export default function AudiencesPage() {
  return (
    <OwnerOnly title="Audiences">
      <Audiences />
    </OwnerOnly>
  );
}
