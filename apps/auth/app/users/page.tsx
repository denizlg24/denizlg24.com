"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import type { DirectoryUser } from "@repo/schemas/cloud";
import { Badge } from "@repo/ui/badge";
import { Input } from "@repo/ui/input";
import { OptionSelect } from "@repo/ui/option-select";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo } from "react";
import { AccountShell, useAccount } from "@/components/account-gate";
import { LoadError, SectionSkeleton, When } from "@/components/account-parts";
import { PageIntro, SectionEmpty } from "@/components/shell-frame";
import { TwoFactorRequired } from "@/components/tenant-parts";
import { directoryApi } from "@/lib/directory-api";

type Realm = DirectoryUser["realm"];
type Sort = "created" | "seen" | "email";
const REALMS = [
  { value: "cloud", label: "Cloud" },
  { value: "public", label: "Public" },
] as const;
const SORTS = [
  { value: "created", label: "Newest" },
  { value: "seen", label: "Last seen" },
  { value: "email", label: "Email" },
] as const;

function time(value: string | null) {
  return value ? new Date(value).getTime() : 0;
}

function matches(user: DirectoryUser, q: string) {
  if (!q) return true;
  return [
    user.email,
    user.name,
    user.username ?? "",
    ...user.apps,
    ...user.audiences,
  ].some((value) => value.toLowerCase().includes(q));
}

function UserRow({ user }: { user: DirectoryUser }) {
  const title = user.name || user.username || user.email;
  return (
    <li className="grid gap-x-6 gap-y-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_7rem]">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-accent-strong">
          <span className="truncate">{title}</span>
          {user.username && user.username !== title && (
            <span className="font-mono text-xs text-muted-foreground">
              @{user.username}
            </span>
          )}
          <Badge variant="outline">{user.realm}</Badge>
          {user.role === "superuser" && <Badge>superuser</Badge>}
          {user.banned && <Badge variant="destructive">banned</Badge>}
          {user.status && user.status !== "active" && (
            <Badge variant="secondary">{user.status}</Badge>
          )}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {user.email}
          {!user.emailVerified && " · unverified"}
          {" · "}
          {user.twoFactorEnabled ? "2FA" : "no 2FA"}
          {user.passkeys > 0 &&
            ` · ${user.passkeys} passkey${user.passkeys === 1 ? "" : "s"}`}
        </span>
      </div>
      <div className="min-w-0 text-xs text-muted-foreground">
        <p className="truncate" title={user.apps.join(", ")}>
          {user.apps.length ? user.apps.join(", ") : "—"}
        </p>
        {user.audiences.length > 0 && (
          <p className="truncate" title={user.audiences.join(", ")}>
            in {user.audiences.join(", ")}
          </p>
        )}
      </div>
      <div className="text-xs text-muted-foreground sm:text-right">
        <p>
          {user.lastSeenAt ? <When value={user.lastSeenAt} /> : "no session"}
        </p>
        <p>
          joined <When value={user.createdAt} />
        </p>
      </div>
    </li>
  );
}

function Directory() {
  const { data, error, loading, reload } = usePoll(directoryApi.list, null);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const q = params.get("q") ?? "";
  const realmParam = params.get("realm");
  const realm: Realm | null =
    realmParam === "cloud" || realmParam === "public" ? realmParam : null;
  const sortParam = params.get("sort");
  const sort: Sort =
    sortParam === "seen" || sortParam === "email" ? sortParam : "created";
  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  };
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (data ?? []).filter(
      (user) => (!realm || user.realm === realm) && matches(user, needle),
    );
    return list.sort((a, b) =>
      sort === "email"
        ? a.email.localeCompare(b.email)
        : sort === "seen"
          ? time(b.lastSeenAt) - time(a.lastSeenAt)
          : time(b.createdAt) - time(a.createdAt),
    );
  }, [data, q, realm, sort]);
  const counts = useMemo(
    () => ({
      cloud: data?.filter((u) => u.realm === "cloud").length ?? 0,
      public: data?.filter((u) => u.realm === "public").length ?? 0,
    }),
    [data],
  );

  return (
    <>
      <PageIntro
        title={
          <>
            Users
            {data && (
              <span className="ml-2 text-base font-normal text-muted-foreground tabular-nums">
                {data.length}
              </span>
            )}
          </>
        }
        description={
          data
            ? `${counts.cloud} cloud · ${counts.public} public`
            : "Every deniz account."
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label="Search users"
          placeholder="Search name, email, app, audience"
          className="w-full sm:max-w-xs"
          value={q}
          onChange={(e) => set("q", e.target.value || null)}
        />
        <OptionSelect
          aria-label="Realm"
          size="default"
          className="text-sm"
          value={realm}
          onValueChange={(next) => set("realm", next)}
          emptyLabel="All realms"
          options={REALMS}
        />
        <OptionSelect
          aria-label="Sort"
          size="default"
          className="text-sm"
          value={sort}
          onValueChange={(next) =>
            set("sort", next && next !== "created" ? next : null)
          }
          options={SORTS}
        />
        {data && rows.length !== data.length && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {rows.length} shown
          </span>
        )}
      </div>
      <section aria-label="User list">
        {error ? (
          <LoadError message={error} onRetry={reload} />
        ) : !data && loading ? (
          <SectionSkeleton rows={6} />
        ) : rows.length === 0 ? (
          <SectionEmpty>No matching users.</SectionEmpty>
        ) : (
          <ul className="divide-y">
            {rows.map((user) => (
              <UserRow key={user.id} user={user} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function DirectoryGate() {
  const account = useAccount();
  if (!account.superuser)
    return (
      <SectionEmpty>Only the service owner sees every account.</SectionEmpty>
    );
  return account.twoFactorEnabled ? (
    <Suspense fallback={<SectionSkeleton rows={6} />}>
      <Directory />
    </Suspense>
  ) : (
    <TwoFactorRequired />
  );
}

export default function UsersPage() {
  return (
    <AccountShell>
      <DirectoryGate />
    </AccountShell>
  );
}
