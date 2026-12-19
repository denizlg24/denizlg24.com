"use client";

import { describeUserAgent } from "@repo/auth-ui/user-agent";
import { EmptyLine, ROW_CONTROL, TABLE_ROW } from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import { toast } from "sonner";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age, HeadCell } from "@/components/parts";
import { useUserDetail } from "@/components/record-context";
import { directoryApi } from "@/lib/directory-api";

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_4rem_4rem_4rem_8.5rem]";

export default function UserSessions() {
  const { detail, reload } = useUserDetail();
  const sessions = [...detail.sessions].sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });

  if (sessions.length === 0) return <EmptyLine label="No sessions" />;
  return (
    <div className="flex flex-col">
      <div className={cn(ROW, "h-8 border-b")}>
        <HeadCell>Device</HeadCell>
        <HeadCell className="hidden md:block">IP</HeadCell>
        <HeadCell className="hidden text-right md:block">Started</HeadCell>
        <HeadCell className="hidden text-right md:block">Active</HeadCell>
        <HeadCell className="hidden text-right md:block">Expires</HeadCell>
        <span />
      </div>
      <ul className="flex flex-col divide-y divide-border/60">
        {sessions.map((session) => (
          <li key={session.id} className={TABLE_ROW}>
            <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
              <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[13px] font-medium text-accent-strong">
                    {describeUserAgent(session.userAgent).label}
                  </span>
                  {session.current ? (
                    <span className="shrink-0 text-[11px] tracking-[0.08em] text-status-good uppercase">
                      this session
                    </span>
                  ) : null}
                </span>
                <span className="truncate text-xs text-muted-foreground md:hidden">
                  {session.ipAddress ?? "—"} · active{" "}
                  <Age value={session.updatedAt} />
                </span>
              </span>
              <span className="hidden truncate font-mono text-xs text-muted-foreground md:block">
                {session.ipAddress ?? "—"}
              </span>
              <Age
                value={session.createdAt}
                className="hidden text-right text-xs text-muted-foreground md:block"
              />
              <Age
                value={session.updatedAt}
                className="hidden text-right text-xs text-muted-foreground md:block"
              />
              <Age
                value={session.expiresAt}
                future
                className="hidden text-right text-xs text-muted-foreground md:block"
              />
              <span className={cn(ROW_CONTROL, "flex justify-end")}>
                {session.current ? null : (
                  <InlineConfirm
                    label="Revoke"
                    onConfirm={async () => {
                      await directoryApi.revokeSession(
                        detail.user.id,
                        session.id,
                      );
                      toast.success("Session revoked");
                      await reload();
                    }}
                  />
                )}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
