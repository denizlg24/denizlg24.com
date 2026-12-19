"use client";

import { Combobox } from "@repo/console/combobox";
import { FilterBar } from "@repo/console/filter-bar";
import { ConsoleSection, EmptyLine, Figures } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { ChoiceGroup } from "@repo/console/settings";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { Dot, healthText } from "@/components/health";
import {
  RANGES,
  type Range,
  type SampleRow,
  type ServiceRow,
  span,
} from "@/lib/admin-rows";
import { healthLabels } from "@/lib/health";
import type { Health } from "@/lib/model";
import { Ago } from "./ago";
import { serviceOptions } from "./form";
import { serviceHref } from "./links";

const RANGE_LABEL: Record<Range, string> = {
  hour: "Hour",
  day: "Day",
  week: "Week",
  month: "Month",
};
const REGION_LABEL: Record<string, string> = {
  eu: "Europe",
  us: "United States",
  as: "Asia",
  au: "Australia",
};

export function MetricsControls({
  service,
  services,
  regions,
  region,
  range,
  summary,
  children,
}: {
  service: string;
  services: ServiceRow[];
  regions: string[];
  region: string;
  range: Range;
  summary: { count: number; average: number | null; peak: number | null };
  children: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const go = (next: { service?: string; region?: string; range?: Range }) => {
    const params = new URLSearchParams();
    params.set("region", next.region ?? region);
    params.set("range", next.range ?? range);
    startTransition(() => {
      router.replace(
        `${serviceHref(next.service ?? service, "metrics")}?${params}`,
        { scroll: false },
      );
    });
  };
  const current = services.find((entry) => entry.id === service);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Combobox
          options={serviceOptions(services).map((option) => ({
            ...option,
            disabled: false,
          }))}
          value={[service]}
          onChange={(next) => {
            const [first] = next;
            if (first && first !== service) go({ service: first });
          }}
          placeholder="Search services"
          trigger={
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 px-2 font-normal"
            >
              {current ? <Dot status={current.status} /> : null}
              <span className="max-w-48 truncate text-accent-strong">
                {current?.name ?? service}
              </span>
              <ChevronDown className="size-3 opacity-60" />
            </Button>
          }
        />
        <ChoiceGroup
          name="region"
          label="Region"
          value={region}
          options={[...new Set([region, ...regions])].sort().map((value) => ({
            value,
            label: REGION_LABEL[value] ?? value,
          }))}
          onChange={(value) => go({ region: value })}
        />
        <ChoiceGroup
          name="range"
          label="Range"
          value={range}
          options={RANGES.map((value) => ({
            value,
            label: RANGE_LABEL[value],
          }))}
          onChange={(value) => go({ range: value })}
        />
      </div>
      <div
        aria-busy={pending}
        className={cn(
          "flex flex-col gap-8 transition-opacity",
          pending && "opacity-50",
        )}
      >
        <Figures
          figures={[
            { label: "Mean", value: span(summary.average) },
            { label: "Peak", value: span(summary.peak) },
            { label: "Checks", value: summary.count.toLocaleString() },
          ]}
        />
        <div className="min-w-0">{children}</div>
      </div>
    </>
  );
}

const PAGE_SIZE = 60;
const STATUSES: readonly Health[] = [
  "down",
  "degraded",
  "unknown",
  "maintenance",
  "operational",
];
const ROW =
  "grid grid-cols-[3.5rem_5.5rem_minmax(0,1fr)] items-start gap-x-4 md:grid-cols-[4rem_6.5rem_6.5rem_5rem_minmax(0,1fr)]";

export function Observations({ samples }: { samples: SampleRow[] }) {
  const url = useUrlState();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const query = url.get("q");
  const statuses = url.getAll("status");
  const observed = url.getAll("observed");
  const filtered = samples.filter(
    (sample) =>
      (statuses.length === 0 || statuses.includes(sample.status)) &&
      (observed.length === 0 || observed.includes(sample.observed)) &&
      matchesQuery(
        query,
        sample.evidence.flatMap((item) => [item.source, item.detail]),
      ),
  );
  const shown = filtered.slice(0, limit);
  const facet = (key: "status" | "observed", selected: string[]) => ({
    key,
    label: key === "status" ? "Status" : "Observed",
    options: STATUSES.filter((status) =>
      samples.some((sample) => sample[key] === status),
    ).map((status) => ({
      value: status,
      label: healthLabels[status],
      icon: <Dot status={status} />,
      hint: samples.filter((sample) => sample[key] === status).length,
    })),
    selected,
    onChange: (value: string[]) => url.set({ [key]: value }),
  });

  return (
    <ConsoleSection label="Observations" count={samples.length}>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => {
          setLimit(PAGE_SIZE);
          url.set({ q: value });
        }}
        placeholder="Search evidence"
        shown={filtered.length}
        total={samples.length}
        facets={[facet("status", statuses), facet("observed", observed)]}
      />
      {filtered.length === 0 ? (
        <EmptyLine
          label={samples.length === 0 ? "No observations" : "No matches"}
        />
      ) : (
        <div className="flex flex-col">
          <div className="grid h-8 grid-cols-[3.5rem_5.5rem_minmax(0,1fr)] items-center gap-x-4 border-b text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground md:grid-cols-[4rem_6.5rem_6.5rem_5rem_minmax(0,1fr)]">
            <span>When</span>
            <span>Status</span>
            <span className="hidden md:block">Observed</span>
            <span className="hidden text-right md:block">Latency</span>
            <span>Evidence</span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {shown.map((sample) => {
              const problems = sample.evidence.filter(
                (item) => item.status !== "operational",
              );
              return (
                <li key={sample.id} className={cn(ROW, "py-2")}>
                  <span className="text-xs text-muted-foreground">
                    <Ago value={sample.at} />
                  </span>
                  <span
                    className={cn(
                      "flex items-center gap-1.5 text-[13px]",
                      healthText[sample.status],
                    )}
                  >
                    <Dot status={sample.status} />
                    {healthLabels[sample.status]}
                  </span>
                  <span
                    className={cn(
                      "hidden text-[13px] md:block",
                      healthText[sample.observed],
                    )}
                  >
                    {healthLabels[sample.observed]}
                  </span>
                  <span className="hidden text-right text-xs tabular-nums text-muted-foreground md:block">
                    {span(sample.latencyMs)}
                  </span>
                  <span className="min-w-0 font-mono text-[11px] text-muted-foreground">
                    {problems.length === 0 ? (
                      <span>{sample.evidence.length} passed</span>
                    ) : (
                      problems.map((item) => (
                        <span
                          key={`${item.source}-${item.at}`}
                          className="block break-words"
                        >
                          <span className={healthText[item.status]}>
                            {item.source}
                          </span>{" "}
                          {item.detail ?? item.status}
                        </span>
                      ))
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {filtered.length > shown.length ? (
            <div className="flex justify-center border-t pt-4">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
              >
                Show {Math.min(PAGE_SIZE, filtered.length - shown.length)} more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </ConsoleSection>
  );
}
