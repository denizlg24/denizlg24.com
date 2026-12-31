"use client";

import {
  SkeletonRows,
  WidgetFrame,
  type WidgetProps,
} from "@/components/desk/frame";
import { Failure } from "@/components/shared";
import { Button } from "@/components/ui/button";
import type { DashboardState } from "@/lib/assistant-types";
import { before, decisions, nowcastMoves } from "@/lib/macro";
import { tone } from "@/lib/utils";
import {
  MacroChart,
  monthLabel,
  Spark,
  shortDay,
  signed,
  signedPercent,
} from "./chart";
import {
  dollars,
  gpuPoints,
  growth,
  trillions,
  useGpuPrices,
  useTokenWeeks,
} from "./compute";
import { latestSurprise, reading, useMacroBoard } from "./economics";
import { likeliest, OddsBar, useFedPath } from "./fed";
import { useNowcast } from "./gdp";

function Open({
  fn,
  label,
  open,
}: {
  fn: string;
  label: string;
  open: (state: DashboardState) => void;
}) {
  return (
    <button
      type="button"
      className="macro-open"
      onClick={() => open({ view: "monitor", fn })}
    >
      {label}
    </button>
  );
}

const headline = [
  "ism-manufacturing-pmi",
  "ism-services-pmi",
  "core-cpi",
  "payrolls",
  "unemployment",
];

export function EconomyWidget({ ctx }: WidgetProps<"economy">) {
  const nowcast = useNowcast();
  const fed = useFedPath();
  const board = useMacroBoard();
  const quarter = nowcast.data?.data.quarters.at(-1);
  const last = quarter ? nowcastMoves(quarter.points).at(-1) : undefined;
  const meetings = fed.data ? decisions(fed.data.data) : [];
  const next = meetings.at(0);
  const end = meetings.at(-1);
  const rows = headline.flatMap(
    (key) => board.data?.data.series.find((row) => row.key === key) ?? [],
  );
  return (
    <WidgetFrame
      label="US economy"
      className="desk-economy"
      ask={
        last && next
          ? `GDPNow is at ${last.value.toFixed(1)}% and futures give a ${Math.round(likeliest(next.odds).value * 100)}% chance the Fed will ${likeliest(next.odds).name.toLowerCase()} on ${next.date}. What does that combination mean for stocks?`
          : undefined
      }
      actions={
        <Button
          variant="ghost"
          size="xs"
          onClick={() => ctx.onOpenView({ view: "monitor", fn: "ECO" })}
        >
          Open
        </Button>
      }
      foot={nowcast.data ? "Atlanta Fed, CME futures, FRED, Finviz" : undefined}
    >
      <div className="desk-economy-top">
        <div>
          <Open fn="GDP" label="GDPNow" open={ctx.onOpenView} />
          {quarter && last ? (
            <>
              <p className="desk-figure">
                <strong>{signed(last.value)}%</strong>
                <span>
                  Q{quarter.quarter.slice(5)} · {shortDay(last.date)}
                  {last.move === null ? null : (
                    <b className={tone(last.move)}> {signed(last.move, 2)}</b>
                  )}
                </span>
              </p>
              <Spark
                points={quarter.points.map((point) => [
                  point.date,
                  point.value,
                ])}
                width={190}
                height={34}
              />
            </>
          ) : nowcast.error ? (
            <Failure error={nowcast.error} retry={nowcast.retry} />
          ) : (
            <SkeletonRows rows={2} label="Loading GDPNow" />
          )}
        </div>
        <div>
          <Open fn="FED" label="Fed decision" open={ctx.onOpenView} />
          {next && end ? (
            <>
              <p className="desk-figure">
                <strong>
                  {likeliest(next.odds).name}{" "}
                  {Math.round(likeliest(next.odds).value * 100)}%
                </strong>
                <span>{shortDay(next.date)}</span>
              </p>
              <OddsBar odds={next.odds} />
              <small className="muted">
                {signed(end.total, 0)} bp by {monthLabel(end.date)}
              </small>
            </>
          ) : fed.error ? (
            <Failure error={fed.error} retry={fed.retry} />
          ) : (
            <SkeletonRows rows={2} label="Loading Fed odds" />
          )}
        </div>
      </div>
      {rows.length ? (
        <table className="data-table">
          <thead>
            <tr>
              <th>Latest data</th>
              <th className="num">Reading</th>
              <th className="num">Before</th>
              <th className="num">vs forecast</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const surprise = latestSurprise(row);
              return (
                <tr key={row.key}>
                  <td title={row.unit}>{row.name}</td>
                  <td className="num">
                    <b>
                      {reading(
                        row.points[row.points.length - 1][1],
                        row.digits,
                      )}
                    </b>
                  </td>
                  <td className="num muted">
                    {reading(row.points[row.points.length - 2][1], row.digits)}
                  </td>
                  <td
                    className={`num ${
                      surprise === null || row.higherIsBetter === null
                        ? ""
                        : tone(row.higherIsBetter ? surprise : -surprise)
                    }`}
                  >
                    {signed(surprise, row.digits)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : board.error ? (
        <Failure error={board.error} retry={board.retry} />
      ) : (
        <SkeletonRows rows={4} label="Loading economic data" />
      )}
    </WidgetFrame>
  );
}

export function ComputeWidget({ ctx }: WidgetProps<"compute">) {
  const gpus = useGpuPrices();
  const tokens = useTokenWeeks();
  const weeks = tokens.data?.data ?? [];
  const last = weeks.at(-1);
  const week = last ? growth(last.total, weeks.at(-2)?.total) : null;
  const month = last ? growth(last.total, weeks.at(-5)?.total) : null;
  return (
    <WidgetFrame
      label="AI compute"
      className="desk-compute"
      ask={
        last
          ? `AI token use was ${trillions(last.total)} last week, ${signedPercent(month, 0)} over four weeks. How do GPU rental prices compare, and what does it mean for chip and cloud stocks?`
          : undefined
      }
      actions={
        <Button
          variant="ghost"
          size="xs"
          onClick={() => ctx.onOpenView({ view: "monitor", fn: "AIX" })}
        >
          Open
        </Button>
      }
      foot={gpus.data ? "United Compute, OpenRouter" : undefined}
    >
      {gpus.data ? (
        <table className="data-table">
          <thead>
            <tr>
              <th>GPU rent</th>
              <th className="num">$ / hour</th>
              <th className="num">Week</th>
              <th className="num">30 days</th>
              <th className="num">Trend</th>
            </tr>
          </thead>
          <tbody>
            {gpus.data.data.map((gpu) => {
              const points = gpuPoints(gpu);
              const price = points[points.length - 1][1];
              return (
                <tr key={gpu.name}>
                  <td>{gpu.name}</td>
                  <td className="num">
                    <b>{dollars(price)}</b>
                  </td>
                  {[7, 30].map((days) => {
                    const change = growth(price, before(points, days, 3));
                    return (
                      <td key={days} className={`num ${tone(change)}`}>
                        {signedPercent(change)}
                      </td>
                    );
                  })}
                  <td className="num">
                    <Spark points={points} width={64} height={18} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : gpus.error ? (
        <Failure error={gpus.error} retry={gpus.retry} />
      ) : (
        <SkeletonRows rows={5} label="Loading GPU prices" />
      )}
      {last ? (
        <div className="desk-tokens">
          <p className="desk-figure">
            <strong>{trillions(last.total)}</strong>
            <span>
              tokens, week of {shortDay(last.week)} ·{" "}
              <b className={tone(week)}>{signedPercent(week, 0)}</b> on the week
              · <b className={tone(month)}>{signedPercent(month, 0)}</b> in 4
            </span>
          </p>
          <MacroChart
            label="Weekly tokens"
            height={120}
            rows={weeks
              .slice(-26)
              .map((row) => ({ date: row.week, total: row.total }))}
            series={[
              {
                key: "total",
                name: "Tokens",
                color: "var(--chart-1)",
                kind: "bar",
                format: trillions,
              },
            ]}
          />
        </div>
      ) : tokens.error ? (
        <Failure error={tokens.error} retry={tokens.retry} />
      ) : (
        <SkeletonRows rows={3} label="Loading token use" />
      )}
    </WidgetFrame>
  );
}
