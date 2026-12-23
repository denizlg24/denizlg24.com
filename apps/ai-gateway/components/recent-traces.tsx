"use client";

import { ConsoleSection, EmptyLine, ROW_LINK } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { count, duration } from "@/lib/format";
import type { TraceRow } from "@/lib/traces";
import { StatusDot } from "./status";
import { row, TR } from "./table";
import { Ago } from "./time";

const COLUMNS =
  "grid-cols-[0.5rem_minmax(0,1fr)_3.5rem_2.75rem] sm:grid-cols-[0.5rem_minmax(0,1fr)_8rem_4.5rem_3.5rem_2.75rem]";

/** The newest traces of a record, and the way to all of them. */
export function RecentTraces({
  traces,
  query,
  by,
}: {
  traces: readonly TraceRow[];
  /** The record's filter on the traces page. */
  query: string;
  by: "model" | "key";
}) {
  return (
    <ConsoleSection
      label="Recent"
      actions={
        <Button asChild variant="ghost" size="sm">
          <Link href={`/traces?${query}`}>
            Traces
            <ArrowRight />
          </Link>
        </Button>
      }
    >
      {traces.length === 0 ? (
        <EmptyLine label="No traces" />
      ) : (
        <ul className="-mt-1">
          {traces.map((trace) => (
            <li key={trace.id} className={TR}>
              <div
                className={row(COLUMNS, "h-9 text-xs text-muted-foreground")}
              >
                <StatusDot status={trace.status} />
                <Link
                  href={`/traces/${trace.id}?${query}`}
                  className={cn(ROW_LINK, "font-normal")}
                >
                  {trace.inputPreview || trace.id}
                </Link>
                <span className="hidden truncate sm:block">
                  {by === "model" ? trace.modelId : trace.keyName}
                </span>
                <span className="hidden text-right tabular-nums sm:block">
                  {count(
                    (trace.promptTokens ?? 0) + (trace.completionTokens ?? 0),
                  )}
                </span>
                <span className="text-right tabular-nums text-accent-strong">
                  {duration(trace.durationMs)}
                </span>
                <span className="text-right">
                  <Ago at={trace.startedAt} />
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </ConsoleSection>
  );
}
