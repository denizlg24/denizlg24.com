"use client";

import { describeUserAgent } from "@repo/auth-ui/user-agent";
import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  ConsoleSection,
  EmptyLine,
  LoadFailure,
  ROW_CONTROL,
  TABLE_ROW,
} from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { toast } from "sonner";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age, HeadCell, TableSkeleton } from "@/components/parts";
import { authClient } from "@/lib/auth-client";

type Session = NonNullable<
  Awaited<ReturnType<typeof authClient.listSessions>>["data"]
>[number];

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_4.5rem_4.5rem_8.5rem]";

async function loadSessions(): Promise<{
  sessions: Session[];
  current: string | null;
}> {
  const [list, current] = await Promise.all([
    authClient.listSessions(),
    authClient.getSession(),
  ]);
  if (list.error)
    throw new Error(list.error.message ?? "Couldn't list sessions");
  const token = current.data?.session.token ?? null;
  const sessions = [...(list.data ?? [])].sort((a, b) => {
    if (a.token === token) return -1;
    if (b.token === token) return 1;
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });
  return { sessions, current: token };
}

const iso = (value: Date | string) => new Date(value).toISOString();

export default function SessionsPage() {
  const { data, error, reload } = usePoll(loadSessions, null);
  const others =
    data?.sessions.filter((session) => session.token !== data.current) ?? [];

  return (
    <ConsoleSection
      label="Sessions"
      count={data?.sessions.length}
      actions={
        others.length > 0 ? (
          <InlineConfirm
            label="Sign out everywhere else"
            confirmLabel={`Sign out ${others.length}`}
            onConfirm={async () => {
              const { error: revokeError } =
                await authClient.revokeOtherSessions();
              if (revokeError)
                throw new Error(
                  revokeError.message ?? "Couldn't sign the others out",
                );
              toast.success("Other devices signed out");
              await reload();
            }}
          />
        ) : null
      }
    >
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton
          row={ROW}
          columns={[
            "hidden md:block w-20",
            "hidden md:block w-8",
            "hidden md:block w-8",
            "ml-auto w-16",
          ]}
          rows={3}
        />
      ) : data.sessions.length === 0 ? (
        <EmptyLine label="No sessions" />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 border-b")}>
            <HeadCell>Device</HeadCell>
            <HeadCell className="hidden md:block">IP</HeadCell>
            <HeadCell className="hidden text-right md:block">
              Signed in
            </HeadCell>
            <HeadCell className="hidden text-right md:block">Active</HeadCell>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {data.sessions.map((session) => {
              const current = session.token === data.current;
              return (
                <li key={session.id} className={TABLE_ROW}>
                  <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-accent-strong">
                          {describeUserAgent(session.userAgent).label}
                        </span>
                        {current ? (
                          <span className="shrink-0 text-[11px] tracking-[0.08em] text-status-good uppercase">
                            this device
                          </span>
                        ) : null}
                      </span>
                      <span className="truncate text-xs text-muted-foreground md:hidden">
                        {session.ipAddress || "—"} · active{" "}
                        <Age value={iso(session.updatedAt)} />
                      </span>
                    </span>
                    <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                      {session.ipAddress || "—"}
                    </span>
                    <Age
                      value={iso(session.createdAt)}
                      className="hidden text-right text-xs text-muted-foreground md:block"
                    />
                    <Age
                      value={iso(session.updatedAt)}
                      className="hidden text-right text-xs text-muted-foreground md:block"
                    />
                    <span className={cn(ROW_CONTROL, "flex justify-end")}>
                      {current ? (
                        <Button asChild size="sm" variant="ghost">
                          <a href="/logout">Sign out</a>
                        </Button>
                      ) : (
                        <InlineConfirm
                          label="Sign out"
                          onConfirm={async () => {
                            const { error: revokeError } =
                              await authClient.revokeSession({
                                token: session.token,
                              });
                            if (revokeError)
                              throw new Error(
                                revokeError.message ?? "Couldn't sign it out",
                              );
                            toast.success("Device signed out");
                            await reload();
                          }}
                        />
                      )}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </ConsoleSection>
  );
}
