"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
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
import { useUrlState } from "@repo/console/use-url-state";
import type { DirectoryUser } from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { useState } from "react";
import { OwnerOnly } from "@/components/gates";
import { Age, Dot, ShowMore, TableSkeleton } from "@/components/parts";
import { directoryApi } from "@/lib/directory-api";
import { timeOf } from "@/lib/format";
import {
  displayName,
  ROLE_LABEL,
  STATUS_LABEL,
  statusOf,
  type UserStatus,
} from "@/lib/users";

const PAGE = 50;
const SORT_KEYS = ["name", "email", "realm", "seen", "created"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "created", desc: true };
const ROW =
  "grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_4rem_3rem_minmax(0,1fr)_4rem_4.5rem]";

function sortValue(user: DirectoryUser, key: SortKey) {
  switch (key) {
    case "name":
      return displayName(user).toLowerCase();
    case "email":
      return user.email;
    case "realm":
      return user.realm;
    case "seen":
      return timeOf(user.lastSeenAt);
    case "created":
      return timeOf(user.createdAt);
  }
}

const STATUS_TONE: Record<UserStatus, "good" | "warning" | "critical"> = {
  active: "good",
  inactive: "warning",
  banned: "critical",
};

function UserRow({ user }: { user: DirectoryUser }) {
  const name = displayName(user);
  const status = statusOf(user);
  return (
    <li className={TABLE_ROW}>
      <div className={cn(ROW, "min-h-9 py-1.5 md:py-0")}>
        <span className="flex min-w-0 items-center gap-2.5">
          <Dot tone={STATUS_TONE[status]} label={STATUS_LABEL[status]} />
          <span className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-2">
            <Link
              href={`/users/${encodeURIComponent(user.id)}`}
              className={ROW_LINK}
            >
              {name}
            </Link>
            {user.role === "superuser" ? (
              <span className="hidden shrink-0 text-[11px] tracking-[0.08em] text-muted-foreground uppercase md:inline">
                owner
              </span>
            ) : null}
            <span className="truncate text-xs text-muted-foreground md:hidden">
              {user.email} · {user.realm}
            </span>
          </span>
        </span>
        <span className="hidden min-w-0 items-center gap-1.5 md:flex">
          <span className="truncate text-[13px] text-foreground">
            {user.email}
          </span>
          {user.emailVerified ? null : (
            <span className="shrink-0 text-[11px] text-status-warning">
              unverified
            </span>
          )}
        </span>
        <span className="hidden text-[13px] text-foreground md:block">
          {user.realm}
        </span>
        <span
          className={cn(
            "hidden text-xs md:block",
            user.twoFactorEnabled
              ? "text-muted-foreground"
              : "text-status-warning",
          )}
        >
          {user.twoFactorEnabled ? "on" : "off"}
        </span>
        <span
          className="hidden truncate text-xs text-muted-foreground md:block"
          title={user.apps.join(", ")}
        >
          {user.apps.length ? user.apps.join(", ") : "—"}
        </span>
        <Age
          value={user.lastSeenAt}
          empty="never"
          className="text-right text-xs text-muted-foreground"
        />
        <Age
          value={user.createdAt}
          className="hidden text-right text-xs text-muted-foreground md:block"
        />
      </div>
    </li>
  );
}

function Directory() {
  const { data, error, reload } = usePoll(directoryApi.list, null);
  const url = useUrlState();
  const [limit, setLimit] = useState(PAGE);
  const query = url.get("q");
  const realms = url.getAll("realm");
  const roles = url.getAll("role");
  const mfa = url.getAll("mfa");
  const statuses = url.getAll("status");
  const apps = url.getAll("app");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);

  const all = data ?? [];
  const filtered = all.filter(
    (user) =>
      (realms.length === 0 || realms.includes(user.realm)) &&
      (roles.length === 0 || roles.includes(user.role ?? "none")) &&
      (mfa.length === 0 ||
        mfa.includes(user.twoFactorEnabled ? "on" : "off")) &&
      (statuses.length === 0 || statuses.includes(statusOf(user))) &&
      (apps.length === 0 || apps.some((app) => user.apps.includes(app))) &&
      matchesQuery(query, [
        user.name,
        user.email,
        user.username,
        user.id,
        ...user.apps,
        ...user.audiences,
      ]),
  );
  const sorted = sortRows(filtered, sort, sortValue);
  const shown = sorted.slice(0, limit);
  const onSort = (column: SortKey) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["seen", "created"])),
    });
  const count = (test: (user: DirectoryUser) => boolean) =>
    all.filter(test).length;
  const seenRoles = [...new Set(all.map((user) => user.role ?? "none"))];
  const seenApps = [...new Set(all.flatMap((user) => user.apps))].sort();

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Users"
        meta={
          data ? (
            <>
              <span>{all.length} accounts</span>
              <MetaDot />
              <span>{count((user) => user.realm === "cloud")} cloud</span>
              <MetaDot />
              <span>{count((user) => user.realm === "public")} public</span>
            </>
          ) : null
        }
      />
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : (
        <FilterBar
          primary
          query={query}
          onQueryChange={(value) => {
            setLimit(PAGE);
            url.set({ q: value });
          }}
          placeholder="Search name, email, app, audience"
          shown={data ? filtered.length : undefined}
          total={data ? all.length : undefined}
          facets={[
            {
              key: "realm",
              label: "Realm",
              options: (["cloud", "public"] as const).map((realm) => ({
                value: realm,
                label: realm === "cloud" ? "Cloud" : "Public",
                hint: count((user) => user.realm === realm),
              })),
              selected: realms,
              onChange: (value) => url.set({ realm: value }),
            },
            {
              key: "role",
              label: "Role",
              options: seenRoles.map((role) => ({
                value: role,
                label: ROLE_LABEL[role] ?? role,
                hint: count((user) => (user.role ?? "none") === role),
              })),
              selected: roles,
              onChange: (value) => url.set({ role: value }),
            },
            {
              key: "mfa",
              label: "Two-factor",
              options: [
                {
                  value: "on",
                  label: "On",
                  hint: count((user) => user.twoFactorEnabled),
                },
                {
                  value: "off",
                  label: "Off",
                  hint: count((user) => !user.twoFactorEnabled),
                },
              ],
              selected: mfa,
              onChange: (value) => url.set({ mfa: value }),
            },
            {
              key: "status",
              label: "Status",
              options: (["active", "inactive", "banned"] as const).map(
                (status) => ({
                  value: status,
                  label: STATUS_LABEL[status],
                  icon: <Dot tone={STATUS_TONE[status]} />,
                  hint: count((user) => statusOf(user) === status),
                }),
              ),
              selected: statuses,
              onChange: (value) => url.set({ status: value }),
            },
            {
              key: "app",
              label: "App",
              options: seenApps.map((app) => ({
                value: app,
                label: app,
                hint: count((user) => user.apps.includes(app)),
              })),
              selected: apps,
              onChange: (value) => url.set({ app: value }),
            },
          ]}
        />
      )}
      {!data ? (
        error ? null : (
          <TableSkeleton
            row={ROW}
            columns={[
              "hidden md:block w-32",
              "hidden md:block w-10",
              "hidden md:block w-6",
              "hidden md:block w-20",
              "ml-auto w-6",
              "hidden md:block ml-auto w-8",
            ]}
            rows={12}
          />
        )
      ) : filtered.length === 0 ? (
        <EmptyLine
          label={all.length === 0 ? "No accounts" : "No matching accounts"}
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Name
            </SortHeader>
            <SortHeader
              column="email"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Email
            </SortHeader>
            <SortHeader
              column="realm"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Realm
            </SortHeader>
            <span className="hidden text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              2FA
            </span>
            <span className="hidden text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:block">
              Apps
            </span>
            <SortHeader column="seen" sort={sort} onSort={onSort} align="end">
              Seen
            </SortHeader>
            <SortHeader
              column="created"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Joined
            </SortHeader>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {shown.map((user) => (
              <UserRow key={user.id} user={user} />
            ))}
          </ul>
          {sorted.length > shown.length ? (
            <ShowMore
              remaining={sorted.length - shown.length}
              step={PAGE}
              onMore={() => setLimit((current) => current + PAGE)}
            />
          ) : null}
        </div>
      )}
    </ConsolePage>
  );
}

export default function UsersPage() {
  return (
    <OwnerOnly title="Users">
      <Directory />
    </OwnerOnly>
  );
}
