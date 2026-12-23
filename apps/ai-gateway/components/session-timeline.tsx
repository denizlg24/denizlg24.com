"use client";

import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { duration } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/labels";
import type { SessionTurn } from "@/lib/sessions";

const GAP_MS = 60_000;

interface Block {
  start: number;
  turns: SessionTurn[];
  end: number;
}

/** Stretches of work with the idle time between them cut out. */
function stretches(turns: readonly SessionTurn[]): Block[] {
  const blocks: Block[] = [];
  for (const turn of turns) {
    const end = turn.startedAt + (turn.durationMs ?? 1000);
    const last = blocks.at(-1);
    if (last && turn.startedAt - last.end < GAP_MS) {
      last.turns.push(turn);
      last.end = Math.max(last.end, end);
    } else blocks.push({ start: turn.startedAt, turns: [turn], end });
  }
  return blocks;
}

export function SessionTimeline({ turns }: { turns: readonly SessionTurn[] }) {
  const blocks = stretches(turns);
  const total = blocks.reduce((sum, block) => sum + block.end - block.start, 0);
  return (
    <div className="overflow-x-auto">
      <div className="flex h-9 min-w-full items-stretch gap-1">
        {blocks.map((block, index) => {
          const span = Math.max(block.end - block.start, 1);
          const before = blocks[index - 1];
          return (
            <div
              key={block.start}
              className="flex min-w-3 items-stretch gap-1"
              style={{ flexGrow: span / total, flexBasis: 0 }}
            >
              {before ? (
                <span
                  title={`${duration(block.start - before.end)} idle`}
                  className="w-1.5 shrink-0 self-center border-y border-border text-transparent"
                >
                  ·
                </span>
              ) : null}
              <div className="relative min-w-0 flex-1 border-b border-border">
                {block.turns.map((turn) => {
                  const failed =
                    turn.status === "error" || turn.status === "rejected";
                  const first = (turn.ttftMs ?? 0) / (turn.durationMs || 1);
                  return (
                    <Link
                      key={turn.id}
                      href={`/traces/${turn.id}`}
                      title={`${turn.inputPreview.slice(0, 80) || STATUS_LABEL[turn.status]} · ${duration(turn.durationMs)}`}
                      aria-label={`Turn at ${duration(turn.startedAt - turns[0]!.startedAt)}`}
                      className={cn(
                        "absolute inset-y-1.5 flex min-w-1 overflow-hidden rounded-[2px] hover:ring-accent-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        // Hundreds of turns are thinner than the ring, which would hide them.
                        turns.length > 100
                          ? "hover:ring-1"
                          : "ring-1 ring-background",
                        failed ? "bg-status-critical" : "bg-series-1",
                      )}
                      style={{
                        left: `${((turn.startedAt - block.start) / span) * 100}%`,
                        width: `${((turn.durationMs ?? 1000) / span) * 100}%`,
                      }}
                    >
                      {failed ? null : (
                        <span
                          aria-hidden
                          className="bg-series-4"
                          style={{ width: `${Math.min(1, first) * 100}%` }}
                        />
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
