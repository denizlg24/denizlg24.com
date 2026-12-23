"use client";

import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { exact } from "@/lib/format";
import type { SessionTurn } from "@/lib/sessions";

/** How the context grew turn by turn, and how much of it was reused. */
export function ContextChart({
  turns,
  from,
}: {
  turns: readonly SessionTurn[];
  /** The number of the first of them in the session. */
  from: number;
}) {
  const top = Math.max(...turns.map((turn) => turn.promptTokens ?? 0), 1);
  return (
    <div
      className={cn(
        "flex h-24 items-end overflow-x-auto border-b",
        turns.length > 150 ? "gap-px" : "gap-0.5",
      )}
    >
      {turns.map((turn, index) => {
        const input = turn.promptTokens ?? 0;
        const cached = turn.cachedTokens ?? 0;
        return (
          <Link
            key={turn.id}
            href={`/traces/${turn.id}`}
            aria-label={`Turn ${from + index}: ${exact(input)} input tokens, ${exact(cached)} cached`}
            title={`${from + index} · ${exact(input)} in · ${exact(cached)} cached`}
            className="flex h-full max-w-6 min-w-0.5 flex-1 shrink-0 flex-col justify-end hover:bg-surface focus-visible:bg-surface focus-visible:outline-none"
          >
            <span
              className="bg-series-2"
              style={{ height: `${((input - cached) / top) * 100}%` }}
            />
            <span
              className="bg-series-1"
              style={{ height: `${(cached / top) * 100}%` }}
            />
          </Link>
        );
      })}
    </div>
  );
}
