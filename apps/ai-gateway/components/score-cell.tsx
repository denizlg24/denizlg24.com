import { cn } from "@repo/ui/utils";
import { score } from "@/lib/format";

/** A 0–1 score as its number over a hairline of its length. */
export function ScoreCell({
  value,
  delta,
  className,
}: {
  value: number | null | undefined;
  /** Against the run compared with. */
  delta?: number | null;
  className?: string;
}) {
  const known = value !== null && value !== undefined;
  return (
    <span className={cn("flex flex-col items-end gap-1", className)}>
      <span className="flex items-baseline gap-1.5 tabular-nums">
        {delta && Math.abs(delta) >= 0.005 ? (
          <span
            className={
              delta > 0
                ? "text-[11px] text-status-good"
                : "text-[11px] text-status-critical"
            }
          >
            {delta > 0 ? "+" : "−"}
            {Math.abs(delta).toFixed(2)}
          </span>
        ) : null}
        <span className={known ? "text-accent-strong" : undefined}>
          {score(value)}
        </span>
      </span>
      <span aria-hidden className="h-0.5 w-full bg-border/60">
        {known ? (
          <span
            className={cn(
              "block h-full",
              value < 0.5 ? "bg-status-critical/70" : "bg-accent-strong/60",
            )}
            style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }}
          />
        ) : null}
      </span>
    </span>
  );
}
