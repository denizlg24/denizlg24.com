"use client";

import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  MetaDot,
} from "@repo/console/page";
import { TypedConfirm } from "@repo/console/typed-confirm";
import type { DirectoryUserDetail } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { LogOut } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useCallback, useState } from "react";
import { toast } from "sonner";
import { OwnerOnly } from "@/components/gates";
import { FactsSkeleton, TitleSkeleton } from "@/components/parts";
import { UserContext } from "@/components/record-context";
import { directoryApi } from "@/lib/directory-api";
import { displayName, STATUS_LABEL, statusOf } from "@/lib/users";

const CRUMBS = [{ href: "/users", label: "Users" }];

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function RevokeAll({
  detail,
  reload,
}: {
  detail: DirectoryUserDetail;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = detail.sessions.filter((session) => !session.current).length;
  const tokens = detail.grants.reduce(
    (sum, grant) => sum + grant.activeTokens,
    0,
  );
  const keyword = detail.user.username ?? detail.user.email;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={others === 0 && tokens === 0}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <LogOut />
        Sign out everywhere
      </Button>
      <TypedConfirm
        open={open}
        onOpenChange={setOpen}
        title={`Sign ${displayName(detail.user)} out everywhere`}
        keyword={keyword}
        actionLabel="Sign out everywhere"
        pending={pending}
        error={error}
        onConfirm={() => {
          setPending(true);
          setError(null);
          directoryApi
            .revokeSessions(detail.user.id)
            .then(async (result) => {
              toast.success(
                `${plural(result.revoked, "session")} ended · ${plural(result.grantsRevoked ?? 0, "token")} revoked · ${plural(result.trustedDevicesForgotten ?? 0, "trusted device")} forgotten`,
              );
              setOpen(false);
              await reload();
            })
            .catch((failure: unknown) => setError(errorMessage(failure)))
            .finally(() => setPending(false));
        }}
      >
        <p className="text-muted-foreground">
          Ends {plural(others, "session")}, revokes every app grant (
          {plural(tokens, "active token")}) and forgets trusted devices, so the
          next sign-in asks for the second factor again.
        </p>
      </TypedConfirm>
    </>
  );
}

function UserFrame({ id, children }: { id: string; children: ReactNode }) {
  const load = useCallback(async (): Promise<DirectoryUserDetail | null> => {
    try {
      return await directoryApi.detail(id);
    } catch (failure) {
      if (isApiError(failure) && failure.status === 404) return null;
      throw failure;
    }
  }, [id]);
  const { data, error, loading, reload } = usePoll(load, null);

  if (!data) {
    // `null` is a loaded answer: the API has no account with this id.
    const missing = data === null && error === null && !loading;
    return (
      <ConsolePage className="gap-8">
        {missing ? (
          <>
            <ConsoleTitle crumbs={CRUMBS} title="Account not found" />
            <EmptyLine
              label={<span className="font-mono text-xs">{id}</span>}
              action={
                <Button asChild size="sm" variant="outline">
                  <Link href="/users">All users</Link>
                </Button>
              }
            />
          </>
        ) : error ? (
          <>
            <ConsoleTitle crumbs={CRUMBS} title="Account" />
            <LoadFailure error={error} onRetry={() => void reload()} />
          </>
        ) : (
          <>
            <TitleSkeleton tabs />
            <FactsSkeleton />
          </>
        )}
      </ConsolePage>
    );
  }

  const { user } = data;
  const base = `/users/${encodeURIComponent(user.id)}`;
  const status = statusOf(user);
  return (
    <UserContext.Provider value={{ detail: data, reload }}>
      <ConsolePage className="gap-8">
        <ConsoleTitle
          crumbs={CRUMBS}
          title={displayName(user)}
          actions={<RevokeAll detail={data} reload={reload} />}
          meta={
            <>
              <span className="truncate">{user.email}</span>
              {user.username && user.username !== displayName(user) ? (
                <>
                  <MetaDot />
                  <span>@{user.username}</span>
                </>
              ) : null}
              <MetaDot />
              <span>{user.realm}</span>
              {user.role === "superuser" ? (
                <>
                  <MetaDot />
                  <span>owner</span>
                </>
              ) : null}
              {status !== "active" ? (
                <>
                  <MetaDot />
                  <span
                    className={
                      status === "banned"
                        ? "text-status-critical"
                        : "text-status-warning"
                    }
                  >
                    {STATUS_LABEL[status].toLowerCase()}
                  </span>
                </>
              ) : null}
            </>
          }
        />
        <ConsoleTabs
          tabs={[
            { href: base, label: "Overview", exact: true },
            {
              href: `${base}/sessions`,
              label: "Sessions",
              badge: data.sessions.length,
            },
            { href: `${base}/apps`, label: "Apps", badge: data.grants.length },
          ]}
        />
        {children}
      </ConsolePage>
    </UserContext.Provider>
  );
}

export default function UserLayout({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>();
  return (
    <OwnerOnly title="Account">
      <UserFrame id={id}>{children}</UserFrame>
    </OwnerOnly>
  );
}
