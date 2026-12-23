"use client";

import {
  ConsoleSection,
  EmptyLine,
  ROW_CONTROL,
  ROW_LINK,
} from "@repo/console/page";
import { useNow } from "@repo/console/use-now";
import { type GatewayState, gatewayStateSchema } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { cancelRequest } from "@/app/actions/traces";
import { count, duration } from "@/lib/format";
import { SOURCE_LABEL } from "@/lib/labels";
import { Dot } from "./status";
import { TR } from "./table";
import { useRun } from "./use-run";

const POLL_MS = 2_000;

/** Null while the gateway is not answering. */
function useGatewayState(initial: GatewayState | null) {
  const [state, setState] = useState(initial);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (document.visibilityState === "visible") {
        try {
          const response = await fetch("/api/live", {
            signal: controller.signal,
          });
          const parsed = gatewayStateSchema.safeParse(await response.json());
          setState(parsed.success ? parsed.data : null);
        } catch {
          if (controller.signal.aborted) return;
          setState(null);
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  return state;
}

const STATE_LABEL = {
  queued: "Queued",
  prompt: "Reading",
  generating: "Writing",
} as const;

const ROW =
  "grid min-h-9 border-b border-border/60 grid-cols-[minmax(0,1fr)_5.5rem_4rem_1.75rem] items-center gap-x-3 md:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)_6rem_6rem_5rem_1.75rem] md:gap-x-4";

export function LiveNow({ initial }: { initial: GatewayState | null }) {
  const state = useGatewayState(initial);
  const now = useNow(1_000, (state?.requests.length ?? 0) > 0);
  const { run, pending } = useRun();

  return (
    <ConsoleSection
      label="Live"
      count={state?.requests.length}
      actions={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {state ? (
            state.models.map((model) => (
              <Link
                key={model.id}
                href={`/models/${model.id}`}
                title={model.error ?? model.build ?? undefined}
                className="flex items-center gap-1.5 text-muted-foreground hover:text-accent-strong"
              >
                <Dot
                  fill={model.healthy ? "bg-status-good" : "bg-status-critical"}
                  label={model.healthy ? "Healthy" : "Down"}
                />
                <span className="font-mono">{model.id}</span>
              </Link>
            ))
          ) : (
            <span className="flex items-center gap-1.5 text-status-critical">
              <Dot fill="bg-status-critical" />
              Gateway unreachable
            </span>
          )}
        </span>
      }
    >
      {!state || state.requests.length === 0 ? (
        <EmptyLine label={state ? "Idle" : "—"} />
      ) : (
        <ul className="flex flex-col border-t border-border/60">
          {state.requests.map((request) => {
            const elapsed = Math.max(0, now - Date.parse(request.startedAt));
            return (
              <li key={request.traceId} className={TR}>
                <div className={cn(ROW, "text-xs text-muted-foreground")}>
                  <span className="hidden items-center gap-1.5 md:flex">
                    <Dot
                      fill={
                        request.state === "queued"
                          ? "bg-status-info/50"
                          : "bg-status-info"
                      }
                      pulse={request.state !== "queued"}
                    />
                    {STATE_LABEL[request.state]}
                    {request.position ? ` ${request.position}` : ""}
                  </span>
                  <Link
                    href={`/traces/${request.traceId}`}
                    className={ROW_LINK}
                  >
                    {request.keyName}
                  </Link>
                  <span className="hidden truncate font-mono md:block">
                    {request.modelId}
                  </span>
                  <span className="hidden md:block">
                    {SOURCE_LABEL[request.source]}
                  </span>
                  <span className="text-right tabular-nums">
                    {request.outputTokens > 0
                      ? `${count(request.outputTokens)} tok`
                      : STATE_LABEL[request.state]}
                  </span>
                  <span
                    suppressHydrationWarning
                    className="text-right tabular-nums text-accent-strong"
                  >
                    {duration(elapsed)}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Cancel the request of ${request.keyName}`}
                    disabled={pending === request.traceId}
                    className={ROW_CONTROL}
                    onClick={() =>
                      void run(
                        request.traceId,
                        () => cancelRequest(request.traceId),
                        "Cancelled",
                      )
                    }
                  >
                    <X />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </ConsoleSection>
  );
}
