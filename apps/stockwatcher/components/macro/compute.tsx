"use client";

import { useMemo, useState } from "react";
import { Gate, Provenance, Segment, useAlt } from "@/components/alt/market";
import type {
  Buildout,
  GpuPrices,
  MacroPoint,
  TokenWeek,
} from "@/lib/alt/macro/types";
import { before, labShares } from "@/lib/macro";
import { tone } from "@/lib/utils";
import {
  Figure,
  joinSeries,
  Legend,
  MacroChart,
  monthLabel,
  Outside,
  palette,
  REST,
  Section,
  Spark,
  shortDay,
  signedPercent,
} from "./chart";

const HOUR = 3_600_000;
export const useGpuPrices = () => useAlt<GpuPrices>("ai.gpu", {}, HOUR);
export const useTokenWeeks = () => useAlt<TokenWeek[]>("ai.tokens", {}, HOUR);

export const dollars = (value: number) => `$${value.toFixed(2)}`;
export const trillions = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(2)}Q` : `${value.toFixed(1)}T`;
export const gpuPoints = (gpu: GpuPrices[number]) =>
  gpu.points.map(({ date, price }): MacroPoint => [date, price]);
export const growth = (now: number, then: number | null | undefined) =>
  then ? (now / then - 1) * 100 : null;

const labNames: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  deepseek: "DeepSeek",
  "x-ai": "xAI",
  "z-ai": "Z.ai",
  meta: "Meta",
  "meta-llama": "Meta",
  mistralai: "Mistral",
  moonshotai: "Moonshot",
  minimax: "MiniMax",
  qwen: "Qwen",
  tencent: "Tencent",
  xiaomi: "Xiaomi",
  nvidia: "NVIDIA",
  stepfun: "StepFun",
};
const labName = (lab: string) => labNames[lab] ?? lab;

function GpuSection() {
  const state = useGpuPrices();
  const [view, setView] = useState<"index" | "price">("index");
  const [hidden, setHidden] = useState<string[]>([]);
  return (
    <Section
      title="GPU rental prices"
      subtitle="One GPU for one hour, median of each cloud’s cheapest rate on demand"
      actions={
        <Segment
          label="View"
          value={view}
          onChange={setView}
          options={[
            ["index", "Change since start"],
            ["price", "Price"],
          ]}
        />
      }
    >
      <Gate state={state}>
        {(result) => {
          const gpus = result.data.map((gpu, i) => ({
            ...gpu,
            color: palette[i % palette.length],
            points: gpuPoints(gpu),
            last: gpu.points[gpu.points.length - 1],
          }));
          const shown = gpus.filter((gpu) => !hidden.includes(gpu.name));
          const format = (value: number) =>
            view === "index" ? signedPercent(value, 0) : dollars(value);
          return (
            <div className="macro-split macro-split-even">
              <div>
                <MacroChart
                  label="GPU rental prices"
                  height={290}
                  levels={view === "index" ? [{ value: 0 }] : []}
                  rows={joinSeries(
                    Object.fromEntries(
                      shown.map((gpu) => [
                        gpu.name,
                        view === "price"
                          ? gpu.points
                          : gpu.points.map(
                              ([date, price]): MacroPoint => [
                                date,
                                growth(price, gpu.points[0][1]) ?? 0,
                              ],
                            ),
                      ]),
                    ),
                  )}
                  series={shown.map((gpu) => ({
                    key: gpu.name,
                    name: gpu.name,
                    color: gpu.color,
                    format,
                  }))}
                />
                <Provenance
                  result={result}
                  detail={
                    <>
                      today’s price can still change ·{" "}
                      <Outside href="https://unitedcompute.ai/gpu-price-index">
                        index
                      </Outside>
                    </>
                  }
                />
              </div>
              <div className="desk-table-wrap">
                <table className="data-table macro-gpus">
                  <thead>
                    <tr>
                      <th>GPU</th>
                      <th className="num">$ / hour</th>
                      <th className="num">Day</th>
                      <th className="num">Week</th>
                      <th className="num">30 days</th>
                      <th className="num macro-extra">Clouds’ range</th>
                      <th className="num macro-extra">Clouds</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gpus.map((gpu) => {
                      const off = hidden.includes(gpu.name);
                      return (
                        <tr key={gpu.name} data-off={off || undefined}>
                          <td>
                            <button
                              type="button"
                              className="macro-name"
                              aria-pressed={!off}
                              title={off ? "Show on chart" : "Hide from chart"}
                              onClick={() =>
                                setHidden(
                                  off
                                    ? hidden.filter((name) => name !== gpu.name)
                                    : [...hidden, gpu.name],
                                )
                              }
                            >
                              <i style={{ background: gpu.color }} />
                              {gpu.name}
                            </button>
                          </td>
                          <td className="num">
                            <b>{dollars(gpu.last.price)}</b>
                          </td>
                          {[1, 7, 30].map((days) => {
                            const change = growth(
                              gpu.last.price,
                              before(gpu.points, days, 3),
                            );
                            return (
                              <td key={days} className={`num ${tone(change)}`}>
                                {signedPercent(change)}
                              </td>
                            );
                          })}
                          <td className="num muted macro-extra">
                            {gpu.last.low === null || gpu.last.high === null
                              ? "—"
                              : `${gpu.last.low.toFixed(2)}–${gpu.last.high.toFixed(2)}`}
                          </td>
                          <td className="num macro-extra">{gpu.last.clouds}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        }}
      </Gate>
    </Section>
  );
}

function TokenSection() {
  const state = useTokenWeeks();
  const [view, setView] = useState<"tokens" | "share">("tokens");
  return (
    <Section
      title="Tokens used"
      subtitle="Weekly prompt and completion tokens on OpenRouter, by lab"
      actions={
        <Segment
          label="View"
          value={view}
          onChange={setView}
          options={[
            ["tokens", "Tokens"],
            ["share", "Share"],
          ]}
        />
      }
    >
      <Gate state={state}>
        {(result) => {
          const weeks = result.data;
          const { labs, rows } = labShares(weeks, 6);
          const last = weeks[weeks.length - 1];
          const prior = weeks.at(-2);
          const priorModels = new Map(
            prior?.models.map((row) => [row.model, row.tokens]),
          );
          const series = [
            ...labs.map((lab, i) => ({
              key: lab,
              name: labName(lab),
              color: palette[i],
            })),
            { key: "other", name: "Other", color: REST },
          ];
          const format = (value: number) =>
            view === "share" ? `${value.toFixed(0)}%` : trillions(value);
          return (
            <div className="macro-split macro-split-even">
              <div>
                <div className="stat-row">
                  <Figure
                    lead
                    label={`Week of ${shortDay(last.week)}`}
                    value={trillions(last.total)}
                    sub="tokens"
                  />
                  {(
                    [
                      ["On the week", 2],
                      ["4 weeks", 5],
                      ["26 weeks", 27],
                    ] as const
                  ).map(([label, back]) => {
                    const change = growth(last.total, weeks.at(-back)?.total);
                    return (
                      <Figure
                        key={label}
                        label={label}
                        value={signedPercent(change, 0)}
                        tone={tone(change)}
                      />
                    );
                  })}
                </div>
                <MacroChart
                  label="Weekly tokens by lab"
                  height={290}
                  rows={rows.map((row) => {
                    const scale = view === "share" ? 100 / row.total : 1;
                    return {
                      date: row.date,
                      ...Object.fromEntries(
                        labs.map((lab) => [lab, row.tokens[lab] * scale]),
                      ),
                      other: row.other * scale,
                    };
                  })}
                  note={(row) =>
                    `Total ${trillions(rows.find((item) => item.date === row.date)?.total ?? 0)}`
                  }
                  series={series.map((item) => ({
                    ...item,
                    kind: "bar",
                    stack: "labs",
                    format,
                  }))}
                />
                <Legend series={series} />
                <Provenance
                  result={result}
                  detail={
                    <>
                      one marketplace, not all AI use; only each week’s largest
                      models are named ·{" "}
                      <Outside href="https://openrouter.ai/rankings">
                        rankings
                      </Outside>
                    </>
                  }
                />
              </div>
              <div className="desk-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Model</th>
                      <th className="num">Tokens</th>
                      <th className="num">Share</th>
                      <th className="num">On the week</th>
                    </tr>
                  </thead>
                  <tbody>
                    {last.models.map((row) => {
                      const then = priorModels.get(row.model);
                      const change = growth(row.tokens, then);
                      return (
                        <tr key={row.model}>
                          <td>
                            {row.model.split("/")[1]}{" "}
                            <small className="muted">{labName(row.lab)}</small>
                          </td>
                          <td className="num">{trillions(row.tokens)}</td>
                          <td className="num">
                            {((row.tokens / last.total) * 100).toFixed(1)}%
                          </td>
                          <td className={`num ${tone(change)}`}>
                            {then ? signedPercent(change, 0) : "new"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        }}
      </Gate>
    </Section>
  );
}

const quarterDate = (quarter: string) =>
  `${quarter.slice(0, 4)}-${String(Number(quarter.slice(5)) * 3 - 1).padStart(2, "0")}-15`;

function MonthlySeries({
  title,
  subtitle,
  rows,
  format,
}: {
  title: string;
  subtitle: string;
  rows: { month: string; value: number }[];
  format: (value: number) => string;
}) {
  const points = rows.map(
    ({ month, value }): MacroPoint => [`${month}-01`, value],
  );
  const last = points.at(-1);
  if (!last) return null;
  const year = growth(last[1], before(points, 365, 20));
  return (
    <Section title={title} subtitle={subtitle}>
      <div className="stat-row">
        <Figure
          label={monthLabel(last[0])}
          value={format(last[1])}
          sub={`${signedPercent(year, 0)} on the year`}
        />
      </div>
      <MacroChart
        label={title}
        height={210}
        period="month"
        rows={joinSeries({ value: points.slice(-72) })}
        series={[
          {
            key: "value",
            name: title,
            color: "var(--chart-1)",
            format,
          },
        ]}
      />
    </Section>
  );
}

function BuildoutSection() {
  const state = useAlt<Buildout>("ai.buildout", {}, HOUR);
  return (
    <Gate state={state}>
      {(result) => {
        const { spending, dataCentres, chips } = result.data;
        return (
          <>
            <SpendingSection spending={spending} />
            <div className="macro-split macro-split-even">
              <MonthlySeries
                title="Data centre construction"
                subtitle="US private spending, annual rate"
                rows={dataCentres}
                format={(value) => `$${value.toFixed(0)}B`}
              />
              <MonthlySeries
                title="TSMC revenue"
                subtitle="Monthly, Taiwan dollars"
                rows={chips}
                format={(value) => `NT$${value.toFixed(0)}B`}
              />
            </div>
            <Provenance result={result} />
          </>
        );
      }}
    </Gate>
  );
}

function SpendingSection({ spending }: { spending: Buildout["spending"] }) {
  const { rows, complete } = useMemo(() => {
    const quarters = [
      ...new Set(
        spending.flatMap((item) => item.quarters.map((row) => row.quarter)),
      ),
    ].sort();
    const all = quarters.map((quarter) => {
      const values = spending.map(
        (item) =>
          [
            item.company,
            item.quarters.find((row) => row.quarter === quarter)?.value,
          ] as const,
      );
      return {
        quarter,
        date: quarterDate(quarter),
        ...Object.fromEntries(values),
        total: values.reduce((sum, [, value]) => sum + (value ?? 0), 0),
        full: values.every(([, value]) => value !== undefined),
      };
    });
    // A quarter some companies have not reported yet would read as a fall.
    const complete = all.filter((row) => row.full);
    return { rows: complete.slice(-24), complete };
  }, [spending]);
  const last = complete.at(-1);
  if (!last) return null;
  const year = growth(last.total, complete.at(-5)?.total);
  const quarter = growth(last.total, complete.at(-2)?.total);
  const series = spending.map((item, i) => ({
    key: item.company,
    name: item.company,
    color: palette[i % palette.length],
  }));
  return (
    <Section
      title="Capital spending"
      subtitle="Cash the largest AI builders put into property and equipment"
    >
      <div className="macro-split macro-split-even">
        <div>
          <div className="stat-row">
            <Figure
              lead
              label={`Q${last.quarter.slice(5)} ${last.quarter.slice(0, 4)}`}
              value={`$${last.total.toFixed(0)}B`}
              sub={spending.map((item) => item.company).join(", ")}
            />
            <Figure
              label="On the quarter"
              value={signedPercent(quarter, 0)}
              tone={tone(quarter)}
            />
            <Figure
              label="On the year"
              value={signedPercent(year, 0)}
              tone={tone(year)}
            />
          </div>
          <MacroChart
            label="Capital spending by quarter"
            height={270}
            period="quarter"
            rows={rows.map(({ full: _, ...row }) => row)}
            note={(row) => `Total $${Number(row.total).toFixed(0)}B`}
            series={series.map((item) => ({
              ...item,
              kind: "bar",
              stack: "spend",
              format: (value) => `$${value.toFixed(0)}B`,
            }))}
          />
          <Legend series={series} />
        </div>
        <div className="desk-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Company</th>
                <th className="num">Latest</th>
                <th className="num">On the quarter</th>
                <th className="num">On the year</th>
                <th className="num">Last 4 quarters</th>
                <th>Trend</th>
              </tr>
            </thead>
            <tbody>
              {spending.map((item) => {
                const latest = item.quarters[item.quarters.length - 1];
                const onQuarter = growth(
                  latest.value,
                  item.quarters.at(-2)?.value,
                );
                const onYear = growth(
                  latest.value,
                  item.quarters.at(-5)?.value,
                );
                return (
                  <tr key={item.company}>
                    <td>{item.company}</td>
                    <td
                      className="num"
                      title={`Q${latest.quarter.slice(5)} ${latest.quarter.slice(0, 4)}`}
                    >
                      <b>${latest.value.toFixed(1)}B</b>
                    </td>
                    <td className={`num ${tone(onQuarter)}`}>
                      {signedPercent(onQuarter, 0)}
                    </td>
                    <td className={`num ${tone(onYear)}`}>
                      {signedPercent(onYear, 0)}
                    </td>
                    <td className="num">
                      $
                      {item.quarters
                        .slice(-4)
                        .reduce((sum, row) => sum + row.value, 0)
                        .toFixed(0)}
                      B
                    </td>
                    <td>
                      <Spark
                        points={item.quarters
                          .slice(-12)
                          .map((row): MacroPoint => [row.quarter, row.value])}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Section>
  );
}

export function ComputeMonitor() {
  return (
    <div className="term-stack macro-scope macro-stack">
      <GpuSection />
      <TokenSection />
      <BuildoutSection />
    </div>
  );
}
