"use client";

import { useNow } from "@repo/console/use-now";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { ArrowUpRight, CornerDownLeft, Wrench } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { count, duration, rate, tokensPerSecond } from "@/lib/format";
import { TextBlock } from "./text-block";
import type { ChatState } from "./use-chat";

function Numbers({ state }: { state: ChatState }) {
  const running = state.status === "running";
  const now = useNow(running ? 200 : 60_000);
  const end = state.endedAt ?? Math.max(now, state.firstAt ?? 0);
  const speed =
    state.firstAt === null
      ? null
      : tokensPerSecond(state.output, state.predictedMs ?? end - state.firstAt);
  const items: [string, string][] = [
    [
      "First token",
      duration(state.firstAt === null ? null : state.firstAt - state.startedAt),
    ],
    ["Tok/s", rate(speed)],
    ["Out", count(state.output)],
    [
      "In",
      state.input === null
        ? "—"
        : `${count(state.input)}${state.cached ? ` (${count(state.cached)} cached)` : ""}`,
    ],
    ["Time", duration(Math.max(0, end - state.startedAt))],
  ];
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
      {items.map(([label, value]) => (
        <div key={label} className="flex gap-1.5">
          <dt>{label}</dt>
          <dd className="text-accent-strong">{value}</dd>
        </div>
      ))}
      {state.finish && state.finish !== "stop" ? (
        <div className="text-status-warning">{state.finish}</div>
      ) : null}
    </dl>
  );
}

/** What one request streamed back, while it does and after. */
export function ChatOutput({
  state,
  onContinue,
}: {
  state: ChatState;
  /** Puts the answer into the conversation. */
  onContinue?: () => void;
}) {
  const [folded, setFolded] = useState(false);
  if (state.status === "idle") return null;
  const running = state.status === "running";
  const quiet = running && !state.text && !state.reasoning;
  return (
    <section aria-label="Output" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-h-7 items-center gap-2 border-b border-border/60 pb-2">
        <div className="min-w-0 flex-1">
          <Numbers state={state} />
        </div>
        {state.text && !running ? (
          <>
            {onContinue ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Continue from this answer"
                title="Continue from this answer"
                onClick={onContinue}
              >
                <CornerDownLeft />
              </Button>
            ) : null}
            <CopyButton value={state.text} label="Copy the answer" />
          </>
        ) : null}
        {state.traceId ? (
          <Button asChild variant="ghost" size="sm">
            <Link href={`/traces/${state.traceId}`}>
              Trace
              <ArrowUpRight />
            </Link>
          </Button>
        ) : null}
      </div>
      {state.reasoning ? (
        <div className="flex flex-col items-start gap-1">
          <button
            type="button"
            aria-expanded={!folded}
            onClick={() => setFolded(!folded)}
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            Reasoning
          </button>
          {folded ? null : (
            <p className="max-h-72 w-full overflow-y-auto border-l border-border pl-3 text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
              {state.reasoning}
            </p>
          )}
        </div>
      ) : null}
      {quiet ? (
        <span
          role="status"
          aria-label="Waiting for the first token"
          className="h-4 w-1.5 animate-pulse bg-accent-strong/60 motion-reduce:animate-none"
        />
      ) : null}
      {state.text ? <TextBlock text={state.text} /> : null}
      {state.tools.map((tool, index) => (
        <div key={index} className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5 font-mono text-xs text-accent-strong">
            <Wrench className="size-3 text-muted-foreground" />
            {tool.name}
          </span>
          <pre className="overflow-x-auto border-l border-border pl-3 font-mono text-xs whitespace-pre-wrap">
            {tool.arguments}
          </pre>
        </div>
      ))}
      {state.error ? (
        <p
          role="alert"
          className="border-l-2 border-status-critical pl-3 text-[13px] break-words text-accent-strong"
        >
          {state.error}
        </p>
      ) : null}
      {state.status === "stopped" ? (
        <p className="text-xs text-muted-foreground">Stopped</p>
      ) : null}
    </section>
  );
}
