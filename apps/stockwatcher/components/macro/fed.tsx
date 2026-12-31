"use client";

import { useState } from "react";
import { Gate, Provenance, Segment, useAlt } from "@/components/alt/market";
import type { FedPath } from "@/lib/alt/macro/types";
import { decisions, pathBefore, targetRange } from "@/lib/macro";
import {
  dayLabel,
  Figure,
  Legend,
  MacroChart,
  Outside,
  Section,
  shortDay,
  signed,
} from "./chart";

export const fedWatchUrl =
  "https://www.cmegroup.com/markets/interest-rates/cme-fedwatch-tool";
export const useFedPath = () => useAlt<FedPath>("fed.path", {}, 20 * 60_000);
const rate = (value: number) => `${value.toFixed(2)}%`;
const chance = (value: number) =>
  value > 0 && value < 0.01 ? "<1%" : `${Math.round(value * 100)}%`;

/** Room after the last meeting for its own step. */
const monthsAfter = (date: string) =>
  new Date(Date.parse(date) + 45 * 86_400_000).toISOString().slice(0, 10);

const names = { cut: "Cut", hold: "Hold", hike: "Hike" } as const;
export function likeliest(odds: { cut: number; hold: number; hike: number }) {
  const [side, value] = (["cut", "hold", "hike"] as const)
    .map((key) => [key, odds[key]] as const)
    .reduce((best, row) => (row[1] > best[1] ? row : best));
  return { name: names[side], value };
}

/** One meeting's three outcomes on a single bar. */
export function OddsBar({
  odds,
}: {
  odds: { cut: number; hold: number; hike: number };
}) {
  const parts = (["cut", "hold", "hike"] as const).filter(
    (side) => odds[side] >= 0.005,
  );
  return (
    <span
      className="odds-bar"
      role="img"
      aria-label={parts
        .map((side) => `${names[side]} ${chance(odds[side])}`)
        .join(", ")}
    >
      {parts.map((side) => (
        <i
          key={side}
          data-side={side}
          style={{ width: `${odds[side] * 100}%` }}
        >
          {odds[side] >= 0.24 ? `${names[side]} ${chance(odds[side])}` : null}
        </i>
      ))}
    </span>
  );
}

function Matrix({ path }: { path: FedPath }) {
  const steps = path.meetings.flatMap((meeting) =>
    meeting.outcomes
      .filter((outcome) => outcome.probability >= 0.005)
      .map((outcome) => outcome.steps),
  );
  const low = Math.min(0, ...steps);
  const columns = Array.from(
    { length: Math.max(0, ...steps) - low + 1 },
    (_, i) => low + i,
  );
  return (
    <div className="desk-table-wrap">
      <table className="data-table fed-matrix">
        <thead>
          <tr>
            <th>Meeting</th>
            {columns.map((step) => (
              <th
                key={step}
                className="num"
                data-now={step === 0 || undefined}
                title={step === 0 ? "Today's target" : undefined}
              >
                {targetRange(path, step)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {path.meetings.map((meeting) => {
            const top = Math.max(
              ...meeting.outcomes.map((outcome) => outcome.probability),
            );
            return (
              <tr key={meeting.date}>
                <td>{dayLabel(meeting.date)}</td>
                {columns.map((step) => {
                  const value =
                    meeting.outcomes.find((outcome) => outcome.steps === step)
                      ?.probability ?? 0;
                  return (
                    <td
                      key={step}
                      className="num"
                      data-top={value === top || undefined}
                      style={{
                        background: value
                          ? `color-mix(in srgb, var(--chart-1) ${Math.round(value * 55)}%, transparent)`
                          : undefined,
                      }}
                    >
                      {value >= 0.005 ? chance(value) : ""}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const comparisons = [
  ["7", "A week ago"],
  ["30", "A month ago"],
  ["90", "3 months ago"],
] as const;

export function FedMonitor() {
  const state = useFedPath();
  const [ago, setAgo] = useState<(typeof comparisons)[number][0]>("30");
  const [meeting, setMeeting] = useState(0);
  return (
    <Gate state={state}>
      {(result) => {
        const path = result.data;
        const rows = decisions(path);
        const [next] = rows;
        const last = rows[rows.length - 1];
        const peak = rows.reduce((best, row) =>
          Math.abs(row.total) > Math.abs(best.total) ? row : best,
        );
        const past = pathBefore(path, Number(ago));
        const lead = likeliest(next.odds);
        const today = new Date(result.fetchedAt).toISOString().slice(0, 10);
        const watched = path.meetings[meeting] ?? path.meetings[0];
        const index = path.meetings.indexOf(watched);
        const trail = path.history.flatMap((row) => {
          const value = row.rates[index];
          return value == null ? [] : [{ date: row.date, value }];
        });
        return (
          <div className="term-stack macro-scope macro-stack">
            <div className="stat-row">
              <Figure
                lead
                label={`Next meeting, ${shortDay(next.date)}`}
                value={`${lead.name} ${chance(lead.value)}`}
                sub={
                  next.kalshi
                    ? `Kalshi: ${likeliest(next.kalshi).name.toLowerCase()} ${chance(likeliest(next.kalshi).value)}`
                    : undefined
                }
              />
              <Figure
                label="Target"
                value={`${targetRange(path, 0)}%`}
                sub={`effective ${rate(path.effective)}`}
              />
              <Figure
                label={`Priced by ${shortDay(last.date)}`}
                value={`${signed(last.total, 0)} bp`}
                sub={`to ${rate(last.rate)}`}
              />
              <Figure
                label="Furthest point"
                value={rate(peak.rate)}
                sub={dayLabel(peak.date)}
              />
            </div>
            <Section
              title="Where the target ends up"
              subtitle="Chance of each target range after every meeting, percent"
              actions={<Outside href={fedWatchUrl}>CME FedWatch</Outside>}
            >
              <Matrix path={path} />
            </Section>
            <div className="macro-split">
              <Section
                title="Priced path"
                subtitle="Effective rate after each meeting"
                actions={
                  <Segment
                    label="Compare with"
                    value={ago}
                    options={comparisons}
                    onChange={setAgo}
                  />
                }
              >
                <MacroChart
                  label="Priced Fed funds path"
                  height={270}
                  rows={[
                    {
                      date: today,
                      now: path.effective,
                    },
                    ...path.meetings.map((item, i) => ({
                      date: item.date,
                      now: item.rate,
                      past: past?.rates[i],
                    })),
                    {
                      date: monthsAfter(last.date),
                      now: last.rate,
                      past: past?.rates[path.meetings.length - 1],
                    },
                  ]}
                  levels={[
                    {
                      value: path.target.high,
                      label: `Target ${targetRange(path, 0)}`,
                    },
                  ]}
                  series={[
                    {
                      key: "now",
                      name: "Now",
                      color: "var(--chart-1)",
                      kind: "step",
                      format: rate,
                    },
                    {
                      key: "past",
                      name: past ? dayLabel(past.date) : "Earlier",
                      color: "var(--chart-2)",
                      kind: "step",
                      dashed: true,
                      format: rate,
                    },
                  ]}
                />
                <Legend
                  series={[
                    { key: "now", name: "Now", color: "var(--chart-1)" },
                    ...(past
                      ? [
                          {
                            key: "past",
                            name: dayLabel(past.date),
                            color: "var(--chart-2)",
                            dashed: true,
                          },
                        ]
                      : []),
                  ]}
                />
              </Section>
              <Section
                title="How the view moved"
                subtitle="Rate priced after one meeting, day by day"
                actions={
                  <select
                    className="studio-select"
                    aria-label="Meeting"
                    value={index}
                    onChange={(event) => setMeeting(Number(event.target.value))}
                  >
                    {path.meetings.map((item, i) => (
                      <option key={item.date} value={i}>
                        {dayLabel(item.date)}
                      </option>
                    ))}
                  </select>
                }
              >
                <MacroChart
                  label={`Rate priced after ${dayLabel(watched.date)}`}
                  height={270}
                  rows={trail}
                  levels={[
                    {
                      value: path.effective,
                      label: `Effective ${rate(path.effective)}`,
                    },
                  ]}
                  series={[
                    {
                      key: "value",
                      name: `After ${dayLabel(watched.date)}`,
                      color: "var(--chart-1)",
                      format: rate,
                    },
                  ]}
                />
              </Section>
            </div>
            <Section
              title="Meeting by meeting"
              subtitle="Each decision on its own: futures against Kalshi’s betting market"
            >
              <div className="desk-table-wrap">
                <table className="data-table fed-meetings">
                  <thead>
                    <tr>
                      <th>Meeting</th>
                      <th>Futures</th>
                      <th>Kalshi</th>
                      <th className="num">Rate after</th>
                      <th className="num">From today</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.date}>
                        <td>{dayLabel(row.date)}</td>
                        <td>
                          <OddsBar odds={row.odds} />
                        </td>
                        <td>
                          {row.kalshi ? <OddsBar odds={row.kalshi} /> : "—"}
                        </td>
                        <td className="num">{rate(row.rate)}</td>
                        <td className="num">{signed(row.total, 0)} bp</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="term-source">
                A futures price is the market’s average rate for that month, so
                the odds assume moves of a quarter point. Rates further out also
                carry a premium for uncertainty. CME’s own figures can differ by
                a few points.
              </p>
            </Section>
            <Provenance result={result} />
          </div>
        );
      }}
    </Gate>
  );
}
