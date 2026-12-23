import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  Figures,
} from "@repo/console/page";
import type { Metadata } from "next";
import { Suspense } from "react";
import { SERIES } from "@/components/chart-colors";
import { TimeChart } from "@/components/charts";
import { PageRefresh } from "@/components/page-refresh";
import { RangePicker } from "@/components/range-picker";
import { MetricsSkeleton } from "@/components/skeletons";
import { Dot } from "@/components/status";
import { Ago } from "@/components/time";
import { signedIn } from "@/lib/auth";
import { type SearchRecord, toParams } from "@/lib/filters";
import { percent, rate } from "@/lib/format";
import { loadGatewayState } from "@/lib/gateway";
import { loadEngines, loadHardware, loadLatestSample } from "@/lib/hardware";
import { loadModels } from "@/lib/models";
import { parseRange, type RangeKey, rangeWindow } from "@/lib/range";

export const metadata: Metadata = { title: "Hardware" };

/** Averages only the buckets that have a sample. */
function mean(values: (number | null)[]): number | null {
  const known = values.filter((value) => value !== null);
  return known.length === 0
    ? null
    : known.reduce((total, value) => total + value, 0) / known.length;
}

const whole = (value: number | null | undefined, unit: string) =>
  value === null || value === undefined ? "—" : `${Math.round(value)}${unit}`;

async function Machine({ range, now }: { range: RangeKey; now: number }) {
  const window = rangeWindow(range, now);
  const [points, engines, latest, state, models] = await Promise.all([
    loadHardware(window),
    loadEngines(window),
    loadLatestSample(),
    loadGatewayState(),
    loadModels(),
  ]);
  const { bucket } = window;
  return (
    <>
      <Figures
        figures={[
          { label: "GPU", value: percent(latest?.utilization) },
          {
            label: "Memory",
            value: whole(latest?.memory, " GB"),
            detail: latest?.memoryTotal
              ? `of ${whole(latest.memoryTotal, " GB")}`
              : null,
          },
          {
            label: "Temperature",
            value: whole(latest?.temperature, "°"),
            tone:
              latest?.temperature && latest.temperature >= 85
                ? "critical"
                : "default",
          },
          { label: "Power", value: whole(latest?.power, " W") },
          {
            label: "Sampled",
            value: <Ago at={latest?.at ?? null} />,
            tone: latest && now - latest.at > 120_000 ? "warning" : "default",
          },
        ]}
      />
      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
        <TimeChart
          label="Utilisation"
          rows={points}
          bucket={bucket}
          unit="percent"
          max={1}
          series={[
            {
              key: "utilization",
              label: "GPU",
              color: SERIES.a,
              as: "area",
            },
          ]}
        />
        <TimeChart
          label="Memory"
          rows={points}
          bucket={bucket}
          unit="gigabytes"
          max={latest?.memoryTotal ?? undefined}
          limit={
            latest?.memoryTotal
              ? { value: latest.memoryTotal, label: "Total" }
              : undefined
          }
          series={[
            { key: "memory", label: "Used", color: SERIES.d, as: "area" },
          ]}
        />
        <TimeChart
          label="Temperature"
          rows={points}
          bucket={bucket}
          unit="celsius"
          series={[
            { key: "temperature", label: "Max", color: SERIES.c, as: "line" },
          ]}
        />
        <TimeChart
          label="Power"
          rows={points}
          bucket={bucket}
          unit="watts"
          series={[
            { key: "power", label: "Draw", color: SERIES.b, as: "line" },
          ]}
        />
      </div>
      {engines.size === 0 ? <EmptyLine label="No engine samples" /> : null}
      {[...engines].map(([modelId, rows]) => {
        const engine = state?.models.find((entry) => entry.id === modelId);
        const slots = models.find((model) => model.id === modelId)?.concurrency;
        return (
          <ConsoleSection
            key={modelId}
            label={
              <span className="flex items-center gap-2 font-mono text-xs tracking-normal normal-case">
                <Dot
                  fill={
                    engine
                      ? engine.healthy
                        ? "bg-status-good"
                        : "bg-status-critical"
                      : "bg-muted-foreground/40"
                  }
                />
                {modelId}
              </span>
            }
            actions={
              <span className="flex gap-4 text-xs text-muted-foreground tabular-nums">
                <span>{percent(mean(rows.map((row) => row.uptime)))} up</span>
                {engine?.build ? (
                  <span className="hidden font-mono text-[11px] sm:inline">
                    {engine.build}
                  </span>
                ) : null}
              </span>
            }
          >
            <div className="grid gap-x-10 gap-y-8 pt-1 lg:grid-cols-2">
              <TimeChart
                label="Output, tok/s"
                value={rate(mean(rows.map((row) => row.output)))}
                rows={rows.map(({ modelId: _, ...row }) => row)}
                bucket={bucket}
                unit="rate"
                series={[
                  {
                    key: "output",
                    label: "Output",
                    color: SERIES.a,
                    as: "area",
                  },
                ]}
              />
              <TimeChart
                label="Prompt, tok/s"
                value={rate(mean(rows.map((row) => row.prompt)))}
                rows={rows.map(({ modelId: _, ...row }) => row)}
                bucket={bucket}
                unit="rate"
                series={[
                  {
                    key: "prompt",
                    label: "Processed",
                    color: SERIES.d,
                    as: "area",
                  },
                ]}
              />
              <TimeChart
                label="Cache and draft"
                rows={rows.map(({ modelId: _, ...row }) => row)}
                bucket={bucket}
                unit="percent"
                max={1}
                series={[
                  {
                    key: "hitRate",
                    label: "Cache hits",
                    color: SERIES.a,
                    as: "line",
                  },
                  {
                    key: "acceptance",
                    label: "Draft accepted",
                    color: SERIES.b,
                    as: "line",
                  },
                ]}
              />
              <TimeChart
                label="Load"
                rows={rows.map(({ modelId: _, ...row }) => row)}
                bucket={bucket}
                unit="count"
                limit={slots ? { value: slots, label: "Slots" } : undefined}
                series={[
                  { key: "running", label: "Running", color: SERIES.a },
                  { key: "queued", label: "Queued", color: SERIES.c },
                ]}
              />
            </div>
          </ConsoleSection>
        );
      })}
    </>
  );
}

export default async function HardwarePage({
  searchParams,
}: {
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const range = parseRange(toParams(await searchParams).get("range"));
  return (
    <ConsolePage className="gap-8">
      <PageRefresh every={30_000} />
      <ConsoleTitle title="Hardware" actions={<RangePicker value={range} />} />
      <Suspense fallback={<MetricsSkeleton figures={5} />}>
        <Machine range={range} now={Date.now()} />
      </Suspense>
    </ConsolePage>
  );
}
