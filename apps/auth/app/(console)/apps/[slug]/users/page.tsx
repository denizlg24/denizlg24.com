"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { FilterBar } from "@repo/console/filter-bar";
import { INPUT_CLASS } from "@repo/console/inline-edit";
import {
  EmptyLine,
  LoadFailure,
  ROW_CONTROL,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import type { TenantUser } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAccount } from "@/components/account-gate";
import { InlineConfirm } from "@/components/inline-confirm";
import {
  Age,
  Dot,
  HeadCell,
  ShowMore,
  TableSkeleton,
} from "@/components/parts";
import { useAppDetail } from "@/components/record-context";
import { timeOf } from "@/lib/format";
import { tenantsApi } from "@/lib/tenants-api";
import { displayName } from "@/lib/users";

const PAGE = 50;
const SORT_KEYS = ["name", "first", "last"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "last", desc: true };
const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1.5fr)_3rem_minmax(0,1fr)_4.5rem_4.5rem_11rem]";

function BlockForm({
  user,
  onDone,
}: {
  user: TenantUser;
  onDone: (blocked: boolean) => void;
}) {
  const { detail } = useAppDetail();
  const [reason, setReason] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <form
      className="flex flex-wrap items-center gap-2 pb-2 md:pl-4"
      onSubmit={(event) => {
        event.preventDefault();
        setPending(true);
        setFailure(null);
        const trimmed = reason.trim();
        tenantsApi
          .blockUser(
            detail.tenant.slug,
            user.id,
            trimmed ? { reason: trimmed } : {},
          )
          .then(() => {
            toast.success(`${displayName(user)} blocked`);
            onDone(true);
          })
          .catch((error: unknown) => setFailure(errorMessage(error)))
          .finally(() => setPending(false));
      }}
    >
      <input
        ref={input}
        aria-label="Reason"
        maxLength={500}
        placeholder="Reason (kept with the block, not shown to them)"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        className={cn(INPUT_CLASS, "h-7 min-w-56 flex-1")}
      />
      <Button type="submit" size="sm" variant="destructive" disabled={pending}>
        {pending ? <Loader2 className="animate-spin" /> : null}
        Block
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => onDone(false)}
      >
        Cancel
      </Button>
      {failure ? (
        <span role="alert" className="text-xs text-status-critical">
          {failure}
        </span>
      ) : null}
    </form>
  );
}

function UserRow({
  user,
  clientNames,
  onChanged,
}: {
  user: TenantUser;
  clientNames: string;
  onChanged: () => Promise<void>;
}) {
  const account = useAccount();
  const { detail } = useAppDetail();
  const slug = detail.tenant.slug;
  const [blocking, setBlocking] = useState(false);
  const name = displayName(user);
  return (
    <li className={TABLE_ROW}>
      <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
        <span className="flex min-w-0 items-center gap-2.5">
          <Dot
            tone={user.blocked ? "critical" : "good"}
            label={user.blocked ? "Blocked" : "Active"}
          />
          <span className="flex min-w-0 flex-col">
            {account.superuser ? (
              <Link
                href={`/users/${encodeURIComponent(user.id)}`}
                className={ROW_LINK}
              >
                {name}
              </Link>
            ) : (
              <span className="truncate text-[13px] font-medium text-accent-strong">
                {name}
              </span>
            )}
            <span className="truncate text-xs text-muted-foreground">
              {user.email}
              {user.emailVerified ? "" : " · unverified"}
            </span>
          </span>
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
        <span className="hidden truncate text-xs text-muted-foreground md:block">
          {clientNames}
        </span>
        <Age
          value={user.firstGrantedAt}
          className="hidden text-right text-xs text-muted-foreground md:block"
        />
        <Age
          value={user.lastIssuedAt}
          empty="never"
          className="hidden text-right text-xs text-muted-foreground md:block"
        />
        <span className={cn(ROW_CONTROL, "flex justify-end gap-1")}>
          {user.blocked ? (
            <InlineConfirm
              label="Unblock"
              confirmLabel="Unblock"
              onConfirm={async () => {
                await tenantsApi.unblockUser(slug, user.id);
                toast.success(`${name} unblocked`);
                await onChanged();
              }}
            />
          ) : blocking ? null : (
            <>
              <InlineConfirm
                label="Sign out"
                onConfirm={async () => {
                  await tenantsApi.signOutUser(slug, user.id);
                  toast.success(`${name} signed out of ${detail.tenant.name}`);
                  await onChanged();
                }}
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setBlocking(true)}
              >
                Block
              </Button>
            </>
          )}
        </span>
      </div>
      {blocking ? (
        <BlockForm
          user={user}
          onDone={(blocked) => {
            setBlocking(false);
            if (blocked) void onChanged();
          }}
        />
      ) : null}
    </li>
  );
}

export default function AppUsers() {
  const { detail } = useAppDetail();
  const slug = detail.tenant.slug;
  const url = useUrlState();
  const query = url.get("q");
  const statuses = url.getAll("status");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const [pages, setPages] = useState(1);
  // The API caps a page at 200; more pages are separate offset reads.
  const load = useCallback(async () => {
    const results = await Promise.all(
      Array.from({ length: pages }, (_, page) =>
        tenantsApi.users(slug, {
          q: query.trim(),
          limit: PAGE,
          offset: page * PAGE,
        }),
      ),
    );
    return {
      users: results.flatMap((result) => result.users),
      total: results[0]?.total ?? 0,
    };
  }, [slug, query, pages]);
  const { data, error, loading, reload } = usePoll(load, null);

  const users = data?.users ?? [];
  const filtered = users.filter(
    (user) =>
      statuses.length === 0 ||
      statuses.includes(user.blocked ? "blocked" : "active"),
  );
  const sorted = sortRows(filtered, sort, (user, key) =>
    key === "name"
      ? displayName(user).toLowerCase()
      : key === "first"
        ? timeOf(user.firstGrantedAt)
        : timeOf(user.lastIssuedAt),
  );
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["first", "last"])) });
  const namesOf = (user: TenantUser) =>
    user.clients
      .map(
        (clientId) =>
          detail.clients.find((client) => client.clientId === clientId)?.name ??
          clientId,
      )
      .join(", ") || "—";

  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setPages(1);
          url.set({ q: value });
        }}
        placeholder="Search username or email"
        shown={data ? filtered.length : undefined}
        total={data?.total}
        facets={[
          {
            key: "status",
            label: "Status",
            options: [
              { value: "active", label: "Active", icon: <Dot tone="good" /> },
              {
                value: "blocked",
                label: "Blocked",
                icon: <Dot tone="critical" />,
              },
            ],
            selected: statuses,
            onChange: (value) => url.set({ status: value }),
          },
        ]}
      >
        {loading && data ? (
          <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
        ) : null}
      </FilterBar>
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton
          row={ROW}
          columns={[
            "hidden md:block w-6",
            "hidden md:block w-20",
            "hidden md:block ml-auto w-6",
            "hidden md:block ml-auto w-6",
            "ml-auto w-24",
          ]}
        />
      ) : filtered.length === 0 ? (
        <EmptyLine
          label={
            query || statuses.length
              ? "No matching users"
              : `Nobody has signed in to ${detail.tenant.name}`
          }
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Person
            </SortHeader>
            <HeadCell className="hidden md:block">2FA</HeadCell>
            <HeadCell className="hidden md:block">Clients</HeadCell>
            <SortHeader
              column="first"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Joined
            </SortHeader>
            <SortHeader
              column="last"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Token
            </SortHeader>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((user) => (
              <UserRow
                key={user.id}
                user={user}
                clientNames={namesOf(user)}
                onChanged={reload}
              />
            ))}
          </ul>
          {data.total > users.length ? (
            <ShowMore
              remaining={data.total - users.length}
              step={PAGE}
              pending={loading}
              onMore={() => setPages((current) => current + 1)}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
