import { Figures } from "@repo/console/page";
import { count, duration, percent, rate, usd } from "@/lib/format";
import type { SeriesPoint, Totals } from "@/lib/stats";
import { SERIES } from "./chart-colors";
import { TimeChart } from "./charts";

/** `+12%` against the window before; nothing when there is nothing to compare. */
function change(now: number | null, before: number | null): string | null {
  if (now === null || !before) return null;
  const delta = (now - before) / before;
  if (Math.abs(delta) < 0.005) return "±0%";
  const text = Math.abs(delta) >= 10 ? ">999%" : percent(Math.abs(delta));
  return `${delta > 0 ? "+" : "−"}${text}`;
}

const detail = (...parts: (string | null | undefined)[]) =>
  parts.filter(Boolean).join(" · ") || undefined;

/** The same figures on the overview, a key and a model, against the window before. */
export function TotalFigures({ now, before }: { now: Totals; before: Totals }) {
  const failing = now.requests ? now.errors / now.requests : null;
  const failed = before.requests ? before.errors / before.requests : null;
  return (
    <Figures
      figures={[
        {
          label: "Requests",
          value: count(now.requests),
          detail: detail(change(now.requests, before.requests)),
        },
        {
          label: "Error rate",
          value: percent(failing),
          tone: failing && failing > 0.05 ? "critical" : "default",
          detail: detail(failed === null ? null : `was ${percent(failed)}`),
        },
        {
          label: "Input",
          value: count(now.input),
          detail: detail(
            now.input ? `${percent(now.cached / now.input)} cached` : null,
            change(now.input, before.input),
          ),
        },
        {
          label: "Output",
          value: count(now.output),
          detail: detail(change(now.output, before.output)),
        },
        {
          label: "Hosted cost",
          value: usd(now.cost),
          detail: detail(change(now.cost, before.cost)),
        },
        {
          label: "First token",
          value: duration(now.ttftP50),
          detail: detail(
            now.ttftP95 === null ? null : `p95 ${duration(now.ttftP95)}`,
          ),
        },
        {
          label: "Duration",
          value: duration(now.durationP50),
          detail: detail(
            now.durationP95 === null
              ? null
              : `p95 ${duration(now.durationP95)}`,
          ),
        },
        {
          label: "Tokens/s",
          value: rate(now.tokensPerSecond),
          detail: detail(
            now.acceptance === null ? null : `${percent(now.acceptance)} draft`,
          ),
        },
      ]}
    />
  );
}

export function TrafficCharts({
  points,
  bucket,
  drill = {},
}: {
  points: SeriesPoint[];
  bucket: number;
  /** The page's own filter, kept when a click opens the traces. */
  drill?: Record<string, string>;
}) {
  return (
    <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
      <TimeChart
        label="Requests"
        rows={points}
        bucket={bucket}
        drill={drill}
        unit="count"
        series={[
          { key: "ok", label: "OK", color: SERIES.a },
          { key: "cancelled", label: "Cancelled", color: SERIES.muted },
          { key: "rejected", label: "Rejected", color: SERIES.warning },
          { key: "error", label: "Error", color: SERIES.error },
        ]}
      />
      <TimeChart
        label="Tokens"
        rows={points}
        bucket={bucket}
        drill={drill}
        unit="count"
        series={[
          { key: "cached", label: "Cached", color: SERIES.a },
          { key: "fresh", label: "Input", color: SERIES.b },
          { key: "output", label: "Output", color: SERIES.c },
        ]}
      />
      <TimeChart
        label="First token"
        rows={points}
        bucket={bucket}
        drill={drill}
        unit="ms"
        series={[
          { key: "ttftP50", label: "p50", color: SERIES.a, as: "line" },
          { key: "ttftP95", label: "p95", color: SERIES.b, as: "line" },
        ]}
      />
      <TimeChart
        label="Duration"
        rows={points}
        bucket={bucket}
        drill={drill}
        unit="ms"
        series={[
          { key: "durationP50", label: "p50", color: SERIES.a, as: "line" },
          { key: "durationP95", label: "p95", color: SERIES.b, as: "line" },
        ]}
      />
    </div>
  );
}
