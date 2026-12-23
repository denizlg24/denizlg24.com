import { cn } from "@repo/ui/utils";
import { count, duration } from "@/lib/format";
import type { TraceSpan } from "@/lib/traces";

const FILL: Record<string, string> = {
  auth: "bg-muted-foreground/40",
  limits: "bg-muted-foreground/40",
  queue: "bg-muted-foreground/40",
  prompt: "bg-series-4",
  reasoning: "bg-series-3",
  output: "bg-series-1",
  tool_call: "bg-series-2",
};

function describe(attributes: TraceSpan["attributes"]): string {
  return Object.entries(attributes)
    .flatMap(([key, value]) =>
      value === null || typeof value === "object"
        ? []
        : key === "name"
          ? [String(value)]
          : [
              typeof value === "number" && key !== "position"
                ? `${count(value)} ${key.replaceAll("_", " ")}`
                : `${key.replaceAll("_", " ")} ${String(value)}`,
            ],
    )
    .join(" · ");
}

/** Round steps, at most five of them. */
function ticks(total: number): number[] {
  const rough = total / 4;
  const power = 10 ** Math.floor(Math.log10(Math.max(rough, 1)));
  const step =
    [1, 2, 5, 10].map((scale) => scale * power).find((size) => size >= rough) ??
    rough;
  const marks: number[] = [];
  for (let at = 0; at <= total; at += step) marks.push(at);
  return marks;
}

/** Where the time went, one bar per phase on one clock. */
export function Waterfall({
  spans,
  total,
  ttft,
}: {
  spans: readonly TraceSpan[];
  total: number;
  ttft: number | null;
}) {
  const end = Math.max(
    total,
    ...spans.map((span) => span.offsetMs + span.durationMs),
    1,
  );
  const at = (ms: number) => `${(ms / end) * 100}%`;
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)_4.5rem] gap-x-3 text-xs">
      <span />
      <div className="relative h-5 text-[11px] tabular-nums text-muted-foreground">
        {ticks(end).map((mark, index) => (
          <span
            key={mark}
            className={cn(
              "absolute whitespace-nowrap",
              index > 0 && "-translate-x-1/2",
            )}
            style={{ left: at(mark) }}
          >
            {mark === 0 ? "0" : duration(mark)}
          </span>
        ))}
      </div>
      <span />
      {spans.map((span) => {
        const width = (span.durationMs / end) * 100;
        const detail = describe(span.attributes);
        const start = (span.offsetMs / end) * 100;
        const right = start + width < 70;
        const inside = !right && start < 30;
        return (
          <div
            key={span.id}
            className="group col-span-3 grid h-7 grid-cols-subgrid items-center border-t border-border/50"
          >
            <span className="truncate text-accent-strong">
              {span.name.replaceAll("_", " ")}
            </span>
            <span className="relative h-full">
              {ttft === null ? null : (
                <span
                  aria-hidden
                  className="absolute inset-y-0 w-px bg-border"
                  style={{ left: at(ttft) }}
                />
              )}
              <span
                className={cn(
                  "absolute top-1/2 h-2.5 min-w-0.5 -translate-y-1/2 rounded-[2px]",
                  FILL[span.name] ?? "bg-series-1",
                )}
                style={{ left: `${start}%`, width: `${width}%` }}
              />
              {detail ? (
                <span
                  className={cn(
                    // Its own ground, so the first-token line passes behind the words.
                    "absolute top-1/2 max-w-[45%] -translate-y-1/2 truncate rounded-[2px] bg-background px-1 text-[11px] leading-4 text-muted-foreground",
                    inside ? "ml-2" : right ? "ml-1" : "mr-1",
                  )}
                  style={
                    inside
                      ? { left: `${start}%` }
                      : right
                        ? { left: `${start + width}%` }
                        : { right: `${100 - start}%` }
                  }
                >
                  {detail}
                </span>
              ) : null}
            </span>
            <span className="text-right tabular-nums text-muted-foreground">
              {duration(span.durationMs)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
