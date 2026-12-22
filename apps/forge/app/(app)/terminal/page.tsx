"use client";

import { EmptyLine, LoadFailure } from "@repo/console/page";
import type { TerminalSession } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Plus, SquareTerminal, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Ago } from "@/components/marks";
import { api, errorMessage } from "@/lib/api";
import { ALL, terminalSessionsQuery } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { mostRecentSession, sessionLabel } from "@/lib/terminal";

const TerminalView = dynamic(
  () =>
    import("@/components/terminal-view").then((module) => module.TerminalView),
  {
    ssr: false,
    loading: () => <div className="min-h-80 flex-1 bg-background" />,
  },
);

const ARM_MS = 4_000;

function SessionTab({
  session,
  active,
  onSelect,
  onKill,
}: {
  session: TerminalSession;
  active: boolean;
  onSelect: () => void;
  onKill: () => Promise<void>;
}) {
  const [armed, setArmed] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <div
      className={cn(
        "group/tab relative -mb-px flex h-10 shrink-0 items-center gap-1 border-b-2 pl-1",
        active
          ? "border-accent-strong"
          : "border-transparent hover:border-border",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onClick={onSelect}
        title={`${session.attachedClients} attached · created ${new Date(session.createdAt).toLocaleString()}`}
        className={cn(
          "flex h-full items-center gap-2 px-1.5 text-[13px] transition-colors",
          active
            ? "font-medium text-accent-strong"
            : "text-muted-foreground hover:text-accent-strong",
        )}
      >
        <span className="font-mono text-xs">{sessionLabel(session.id)}</span>
        <Ago
          value={session.lastActivityAt}
          className="text-[11px] font-normal text-muted-foreground"
        />
        {session.attachedClients > (active ? 1 : 0) ? (
          <span
            className="size-1.5 rounded-full bg-status-info"
            title={`${session.attachedClients} attached`}
          />
        ) : null}
      </button>
      <button
        type="button"
        aria-label={
          armed
            ? `Confirm kill ${sessionLabel(session.id)}`
            : `Kill ${sessionLabel(session.id)}`
        }
        disabled={pending}
        onClick={() => {
          if (!armed) {
            setArmed(true);
            return;
          }
          setArmed(false);
          setPending(true);
          void onKill().finally(() => setPending(false));
        }}
        onBlur={() => setArmed(false)}
        className={cn(
          "flex h-6 items-center rounded px-1 text-[11px] transition-colors",
          armed
            ? "bg-destructive text-white"
            : "text-muted-foreground opacity-60 hover:text-status-critical group-hover/tab:opacity-100 focus-visible:opacity-100",
        )}
      >
        {armed ? "Kill" : <X className="size-3" />}
      </button>
    </div>
  );
}

export default function TerminalPage() {
  const [active, setActive] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);
  // A view keyed by this; bumping it opens a new session.
  const [generation, setGeneration] = useState(0);
  const [minting, setMinting] = useState(false);
  const sessions = useQuery(terminalSessionsQuery, ALL, {
    intervalMs: minting ? 2_000 : 15_000,
  });
  const [fetched, setFetched] = useState(false);

  useEffect(() => {
    let live = true;
    void terminalSessionsQuery.load(ALL, true).then(() => {
      if (live) setFetched(true);
    });
    return () => {
      live = false;
    };
  }, []);

  // Visiting must never mint a session: attach to the most recent one, or
  // wait. A cached list can still name a session killed since the last visit.
  if (!resolved && fetched && sessions.data && !sessions.error) {
    setResolved(true);
    setActive(mostRecentSession(sessions.data)?.id ?? null);
  }

  const list = sessions.data ?? [];
  if (minting && active !== null && list.some((item) => item.id === active)) {
    setMinting(false);
  }
  const showView = resolved && (active !== null || minting);
  const pendingTab = minting && !list.some((session) => session.id === active);

  const kill = async (id: string) => {
    try {
      await api.terminal.kill(id);
      const remaining = list.filter((session) => session.id !== id);
      terminalSessionsQuery.prime(ALL, remaining);
      if (active === id) {
        setActive(mostRecentSession(remaining)?.id ?? null);
        setMinting(false);
        setGeneration((value) => value + 1);
      }
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const open = () => {
    setActive(null);
    setMinting(true);
    setGeneration((value) => value + 1);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b px-4 md:px-6">
        <h1 className="flex shrink-0 items-center gap-2 py-2 font-calistoga text-lg text-accent-strong">
          Terminal
        </h1>
        <div
          role="tablist"
          aria-label="Sessions"
          className="flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {list.map((session) => (
            <SessionTab
              key={session.id}
              session={session}
              active={session.id === active}
              onSelect={() => {
                setMinting(false);
                setActive(session.id);
              }}
              onKill={() => kill(session.id)}
            />
          ))}
          {pendingTab ? (
            <span className="-mb-px flex h-10 shrink-0 items-center border-b-2 border-accent-strong px-2 font-mono text-xs text-muted-foreground">
              new…
            </span>
          ) : null}
        </div>
        {list.length > 0 || minting ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={open}
            disabled={pendingTab}
            aria-label="New session"
            className="shrink-0"
          >
            <Plus />
            <span className="hidden sm:inline">New session</span>
          </Button>
        ) : null}
      </div>
      {!resolved ? (
        sessions.error && !sessions.loading ? (
          <div className="px-4 md:px-6">
            <LoadFailure
              error={sessions.error}
              onRetry={() => void sessions.reload()}
            />
          </div>
        ) : (
          <Skeleton className="m-4 flex-1 md:m-6" />
        )
      ) : showView ? (
        <TerminalView
          key={generation}
          sessionId={active}
          onSession={(id) => setActive(id)}
          onConnected={() => terminalSessionsQuery.invalidate()}
        />
      ) : (
        <div className="px-4 pt-6 md:px-6">
          <EmptyLine
            label={
              <span className="flex items-center gap-2">
                <SquareTerminal className="size-4" />
                No sessions
              </span>
            }
            action={
              <Button size="sm" onClick={open}>
                <Plus />
                New session
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}
