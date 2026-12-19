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
import type { TenantSummary } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useAccount } from "@/components/account-gate";
import {
  appHref,
  SIGNUP_LABELS,
  TENANT_ACCESS_LABELS,
  TENANT_MFA_LABELS,
} from "@/components/app-parts";
import { TwoFactorRequired } from "@/components/gates";
import { AppLogo, Dot, HeadCell, TableSkeleton } from "@/components/parts";
import { loadTenantRoute, tenantsApi } from "@/lib/tenants-api";

const loadTenants = () => loadTenantRoute(tenantsApi.list);
const SORT_KEYS = ["name", "people", "clients", "created"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "name", desc: false };
const ROW =
  "grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.5fr)_4.5rem_4.5rem_6rem_5rem_6rem_4.5rem]";

function sortValue(app: TenantSummary, key: SortKey) {
  switch (key) {
    case "name":
      return app.name.toLowerCase();
    case "people":
      return app.userCount;
    case "clients":
      return app.clientCount;
    case "created":
      return Date.parse(app.createdAt);
  }
}

function AppTable({ apps }: { apps: TenantSummary[] }) {
  const url = useUrlState();
  const query = url.get("q");
  const signup = url.getAll("signup");
  const statuses = url.getAll("status");
  const roles = url.getAll("role");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const filtered = apps.filter(
    (app) =>
      (signup.length === 0 || signup.includes(app.signup)) &&
      (statuses.length === 0 ||
        statuses.includes(app.disabled ? "disabled" : "active")) &&
      (roles.length === 0 || roles.includes(app.access)) &&
      matchesQuery(query, [app.name, app.slug, app.homepageUrl]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(
        toggleSort(sort, column, ["people", "clients", "created"]),
      ),
    });
  const mixed = new Set(apps.map((app) => app.access)).size > 1;

  return (
    <>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search name, slug, homepage"
        shown={filtered.length}
        total={apps.length}
        facets={[
          {
            key: "signup",
            label: "New accounts",
            options: (["open", "invite", "closed"] as const).map((value) => ({
              value,
              label: SIGNUP_LABELS[value],
              hint: apps.filter((app) => app.signup === value).length,
            })),
            selected: signup,
            onChange: (value) => url.set({ signup: value }),
          },
          {
            key: "status",
            label: "Status",
            options: [
              {
                value: "active",
                label: "Active",
                icon: <Dot tone="good" />,
                hint: apps.filter((app) => !app.disabled).length,
              },
              {
                value: "disabled",
                label: "Disabled",
                icon: <Dot tone="muted" />,
                hint: apps.filter((app) => app.disabled).length,
              },
            ],
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
          ...(mixed
            ? [
                {
                  key: "role",
                  label: "Role",
                  options: (["owner", "admin", "superuser"] as const).map(
                    (value) => ({
                      value,
                      label: TENANT_ACCESS_LABELS[value],
                      hint: apps.filter((app) => app.access === value).length,
                    }),
                  ),
                  selected: roles,
                  onChange: (value: string[]) => url.set({ role: value }),
                },
              ]
            : []),
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine label="No matching apps" />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Name
            </SortHeader>
            <SortHeader
              column="people"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              People
            </SortHeader>
            <SortHeader
              column="clients"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Clients
            </SortHeader>
            <HeadCell className="hidden md:block">Sign-up</HeadCell>
            <HeadCell className="hidden md:block">2FA</HeadCell>
            <HeadCell className="hidden md:block">
              {mixed ? "Your role" : ""}
            </HeadCell>
            <SortHeader
              column="created"
              sort={sort}
              onSort={onSort}
              align="end"
            >
              Created
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((app) => (
              <li key={app.id} className={TABLE_ROW}>
                <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <AppLogo name={app.name} logoUrl={app.logoUrl} />
                    <span className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-2.5">
                      <Link
                        href={appHref(app.slug)}
                        className={cn(
                          ROW_LINK,
                          app.disabled && "text-muted-foreground",
                        )}
                      >
                        {app.name}
                      </Link>
                      <span className="hidden truncate font-mono text-[11px] text-muted-foreground md:inline">
                        {app.slug}
                      </span>
                      <span className="truncate text-xs text-muted-foreground md:hidden">
                        {app.userCount} people · {app.clientCount} clients
                        {app.disabled ? " · disabled" : ""}
                      </span>
                    </span>
                    {app.disabled ? (
                      <span className="hidden shrink-0 text-[11px] text-status-warning md:inline">
                        disabled
                      </span>
                    ) : null}
                  </span>
                  <span className="hidden text-right text-[13px] tabular-nums md:block">
                    {app.userCount}
                  </span>
                  <span className="hidden text-right text-[13px] tabular-nums md:block">
                    {app.clientCount}
                  </span>
                  <span className="hidden text-xs text-muted-foreground md:block">
                    {SIGNUP_LABELS[app.signup]}
                  </span>
                  <span className="hidden text-xs text-muted-foreground md:block">
                    {app.audienceId ? "Audience" : TENANT_MFA_LABELS[app.mfa]}
                  </span>
                  <span className="hidden text-xs text-muted-foreground md:block">
                    {mixed ? TENANT_ACCESS_LABELS[app.access] : ""}
                  </span>
                  <span className="text-right text-xs text-muted-foreground tabular-nums">
                    {new Date(app.createdAt).toLocaleDateString(undefined, {
                      month: "short",
                      year: "2-digit",
                    })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export default function AppsPage() {
  const account = useAccount();
  const { data, error, reload } = usePoll(loadTenants, null);
  const canCreate = account.superuser;

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Apps"
        meta={
          data?.status === "ok" ? (
            <span>
              {data.data.length} {canCreate ? "apps" : "you manage"}
            </span>
          ) : null
        }
        actions={
          canCreate ? (
            <Button asChild size="sm">
              <Link href="/apps/new">
                <Plus />
                New app
              </Link>
            </Button>
          ) : null
        }
      />
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton
          row={ROW}
          columns={[
            "hidden md:block ml-auto w-6",
            "hidden md:block ml-auto w-6",
            "hidden md:block w-14",
            "hidden md:block w-12",
            "hidden md:block w-12",
            "ml-auto w-10",
          ]}
          rows={5}
        />
      ) : data.status === "mfa-required" ? (
        <TwoFactorRequired />
      ) : data.status === "not-found" ? (
        <LoadFailure error="This server doesn't offer apps" />
      ) : data.data.length === 0 ? (
        <EmptyLine
          label={canCreate ? "No apps" : "You don't manage any apps"}
          action={
            canCreate ? (
              <Button asChild size="sm" variant="outline">
                <Link href="/apps/new">New app</Link>
              </Button>
            ) : null
          }
        />
      ) : (
        <AppTable apps={data.data} />
      )}
    </ConsolePage>
  );
}
