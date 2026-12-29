"use client";

import type {
  CreateVivadoTerminalInput,
  VivadoTerminal,
  VivadoTerminalKind,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { CircuitBoard, SquareTerminal, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import { ArmedButton } from "./armed-button";
import { useVivado, type VivadoClient } from "./host";
import { Ago, EmptyLine, LABEL_CLASS, LoadFailure, useAction } from "./marks";
import { Picker } from "./picker";
import {
  ALL,
  IDLE_MS,
  projectsQuery,
  terminalsQuery,
  useVivadoQuery,
} from "./query";
import { useUrlState } from "./use-url-state";

const RelayTerminal = dynamic(() => import("./relay-terminal"), {
  ssr: false,
  loading: () => <div className="min-h-0 flex-1 bg-[#161616]" />,
});

export const TERMINAL_LABEL: Record<VivadoTerminalKind, string> = {
  shell: "Shell",
  tcl: "Tcl console",
};

export async function openTerminal(
  client: VivadoClient,
  input: CreateVivadoTerminalInput,
): Promise<VivadoTerminal> {
  const terminal = await client.post<VivadoTerminal>("terminals", input);
  terminalsQuery.invalidate(client);
  return terminal;
}

export function latestTerminal(
  terminals: readonly VivadoTerminal[],
): VivadoTerminal | null {
  return terminals.reduce<VivadoTerminal | null>(
    (latest, terminal) =>
      latest === null ||
      Date.parse(terminal.lastActivityAt) > Date.parse(latest.lastActivityAt)
        ? terminal
        : latest,
    null,
  );
}

function TerminalSkeleton() {
  return <Skeleton className="m-4 min-h-0 flex-1" />;
}

/** One project's shell or Tcl console: attaches to an open one, never opens one. */
export function ProjectTerminal({
  projectId,
  kind,
}: {
  projectId: string;
  kind: VivadoTerminalKind;
}) {
  const { client } = useVivado();
  const { pending, run } = useAction();
  // Starting a second one replaces the pick; the list alone orders by activity.
  const [chosen, setChosen] = useState<string | null>(null);
  const query = useVivadoQuery(terminalsQuery, ALL, { interval: IDLE_MS });
  if (!query.data) {
    return query.error ? (
      <div className="px-4">
        <LoadFailure error={query.error} onRetry={() => void query.reload()} />
      </div>
    ) : (
      <TerminalSkeleton />
    );
  }
  const own = query.data.terminals.filter(
    (terminal) => terminal.projectId === projectId && terminal.kind === kind,
  );
  const active =
    own.find((terminal) => terminal.id === chosen) ?? latestTerminal(own);
  const open = () =>
    run(async () => {
      setChosen((await openTerminal(client, { kind, projectId })).id);
    });
  if (!active) {
    return (
      <div className="px-4">
        <EmptyLine
          label={`No ${TERMINAL_LABEL[kind].toLowerCase()} open`}
          action={
            <Button size="sm" disabled={pending} onClick={() => void open()}>
              <SquareTerminal />
              Open
            </Button>
          }
        />
      </div>
    );
  }
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b px-3 text-xs text-muted-foreground">
        {own.length > 1 ? (
          <Picker
            variant="quiet"
            label="Terminal"
            value={active.id}
            onChange={(id) => setChosen(id)}
            options={own.map((terminal) => ({
              value: terminal.id,
              hint: <Ago value={terminal.lastActivityAt} />,
            }))}
            mono
          />
        ) : (
          <span className="px-2">
            <Ago value={active.createdAt} />
          </span>
        )}
        <span className="flex-1" />
        <ArmedButton
          compact
          label="Kill"
          icon={<X />}
          onConfirm={async () => {
            await client.del(`terminals/${active.id}`);
            terminalsQuery.prime(ALL, {
              terminals: (query.data?.terminals ?? []).filter(
                (terminal) => terminal.id !== active.id,
              ),
            });
          }}
        />
      </div>
      <RelayTerminal
        key={active.id}
        terminalId={active.id}
        label={`${projectId} ${TERMINAL_LABEL[kind]}`}
      />
    </>
  );
}

function TerminalTab({
  terminal,
  active,
  onSelect,
  onKill,
}: {
  terminal: VivadoTerminal;
  active: boolean;
  onSelect: () => void;
  onKill: () => Promise<void>;
}) {
  const name = terminal.projectId ?? terminal.id.slice(0, 6);
  return (
    <div
      className={cn(
        "relative -mb-px flex h-10 shrink-0 items-center border-b-2",
        active
          ? "border-accent-strong"
          : "border-transparent hover:border-border",
      )}
    >
      <button
        type="button"
        aria-current={active || undefined}
        title={`Created ${new Date(terminal.createdAt).toLocaleString()}`}
        onClick={onSelect}
        className={cn(
          "flex h-full items-center gap-2 rounded-sm px-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
          active
            ? "font-medium text-accent-strong"
            : "text-muted-foreground hover:text-accent-strong",
        )}
      >
        <span className="max-w-40 truncate">{name}</span>
        <span className={cn(LABEL_CLASS, "text-[10px]")}>{terminal.kind}</span>
        <Ago
          value={terminal.lastActivityAt}
          className="text-[11px] font-normal text-muted-foreground"
        />
      </button>
      <ArmedButton
        compact
        label={`Kill ${name}`}
        armedLabel="Kill"
        icon={<X />}
        onConfirm={onKill}
      />
    </div>
  );
}

export function TerminalsPage() {
  const { client, routes, Frame } = useVivado();
  const url = useUrlState();
  const { pending, run } = useAction();
  const [project, setProject] = useState<string | null>(null);
  const query = useVivadoQuery(terminalsQuery, ALL, { interval: IDLE_MS });
  const projects = useVivadoQuery(projectsQuery, ALL);

  const terminals = [...(query.data?.terminals ?? [])].sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
  const active =
    terminals.find((terminal) => terminal.id === url.get("terminal")) ??
    latestTerminal(terminals);

  const open = (kind: VivadoTerminalKind) =>
    run(async () => {
      const terminal = await openTerminal(client, {
        kind,
        projectId: project ?? undefined,
      });
      url.set({ terminal: terminal.id });
    });
  const kill = async (terminal: VivadoTerminal) => {
    await client.del(`terminals/${terminal.id}`);
    terminalsQuery.prime(ALL, {
      terminals: terminals.filter((other) => other.id !== terminal.id),
    });
  };

  return (
    <Frame
      bleed
      title="Terminals"
      icon={<SquareTerminal />}
      crumbs={[{ label: "Vivado", href: routes.root }]}
      actions={
        <>
          <Picker
            variant="quiet"
            label="Project"
            placeholder="Project"
            value={project}
            onChange={setProject}
            clearable
            options={(projects.data?.projects ?? [])
              .filter((each) => each.state === "ready")
              .map((each) => ({ value: each.id }))}
            className="max-w-28 sm:max-w-48"
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => void open("shell")}
            aria-label="New shell"
          >
            <SquareTerminal />
            <span className="hidden sm:inline">Shell</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => void open("tcl")}
            aria-label="New Tcl console"
          >
            <CircuitBoard />
            <span className="hidden sm:inline">Tcl</span>
          </Button>
        </>
      }
    >
      {!query.data ? (
        query.error ? (
          <div className="px-4">
            <LoadFailure
              error={query.error}
              onRetry={() => void query.reload()}
            />
          </div>
        ) : (
          <TerminalSkeleton />
        )
      ) : active ? (
        <>
          <nav
            aria-label="Terminals"
            className="flex shrink-0 items-stretch gap-1 overflow-x-auto border-b px-2 [scrollbar-width:none]"
          >
            {terminals.map((terminal) => (
              <TerminalTab
                key={terminal.id}
                terminal={terminal}
                active={terminal.id === active.id}
                onSelect={() => url.set({ terminal: terminal.id })}
                onKill={() => kill(terminal)}
              />
            ))}
          </nav>
          <RelayTerminal
            key={active.id}
            terminalId={active.id}
            label={`${active.projectId ?? "Host"} ${TERMINAL_LABEL[active.kind]}`}
          />
        </>
      ) : (
        <div className="px-4">
          <EmptyLine label="No terminals" />
        </div>
      )}
    </Frame>
  );
}
