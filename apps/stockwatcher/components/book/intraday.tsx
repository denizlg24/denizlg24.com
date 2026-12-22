"use client";

import { useState } from "react";
import useSWR from "swr";
import type { IntradayCurve } from "@/lib/portfolio-intraday";
import { compact, tone } from "@/lib/utils";
import { api, Failure } from "../shared";

type Response = IntradayCurve & {
  benchmark: string;
  omitted: string[];
  source: string;
  asOf: string;
};

const W = 720;
const H = 200;
const PAD = { top: 10, right: 46, bottom: 22, left: 4 };

const pct = (value: number | null | undefined, digits = 2) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;

const signedAmount = (value: number) =>
  `${value > 0 ? "+" : ""}${compact(value)}`;

const clock = (time: number) =>
  new Date(time * 1000).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });

function Chart({ data }: { data: Response }) {
  const [hover, setHover] = useState<number | null>(null);
  const points = data.points;
  if (points.length < 2)
    return <p className="book-none">No intraday bars yet for this session.</p>;
  const values = points.flatMap((point) => [
    point.percent ?? 0,
    ...(point.bench == null ? [] : [point.bench]),
  ]);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const span = high - low || 1;
  const first = points[0].time;
  const width = points.at(-1)!.time - first || 1;
  // Time-proportional, so a gap between two exchanges' sessions stays visible.
  const x = (time: number) =>
    PAD.left + ((time - first) / width) * (W - PAD.left - PAD.right);
  const y = (value: number) =>
    PAD.top + ((high - value) / span) * (H - PAD.top - PAD.bottom);
  const path = (read: (i: number) => number | null) => {
    let d = "";
    let pen = false;
    points.forEach((point, i) => {
      const value = read(i);
      if (value == null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(point.time).toFixed(1)},${y(value).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const book = path((i) => points[i].percent);
  const bench = path((i) => points[i].bench);
  const area = `${book}L${x(points.at(-1)!.time)},${y(low)}L${x(first)},${y(low)}Z`;
  const ticks = [low, (low + high) / 2, high].map(
    (value) => Math.round(value * 100) / 100,
  );
  const labels = [0, Math.floor((points.length - 1) / 2), points.length - 1];
  const shown =
    hover == null ? points.length - 1 : Math.min(hover, points.length - 1);
  const at = points[shown];
  return (
    <div className="book-chart">
      <div className="book-chart-readout" aria-live="polite">
        <span>{clock(at.time)}</span>
        <span>
          <i className="book-key book-key-book" /> Book{" "}
          <strong className={tone(at.pnl)}>
            {signedAmount(at.pnl)} {data.base}
          </strong>{" "}
          <span className={tone(at.percent)}>{pct(at.percent)}</span>
        </span>
        <span>
          <i className="book-key book-key-bench" /> {data.benchmark}{" "}
          <strong className={tone(at.bench)}>{pct(at.bench)}</strong>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="book-chart-svg"
        role="img"
        aria-label={`Book ${pct(points.at(-1)?.percent)} today versus ${data.benchmark} ${pct(points.at(-1)?.bench)}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const time =
            first +
            ((((event.clientX - box.left) / box.width) * W - PAD.left) /
              (W - PAD.left - PAD.right)) *
              width;
          let nearest = 0;
          for (let i = 1; i < points.length; i++)
            if (
              Math.abs(points[i].time - time) <
              Math.abs(points[nearest].time - time)
            )
              nearest = i;
          setHover(nearest);
        }}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(tick)}
              y2={y(tick)}
              className={tick === 0 ? "book-zero" : "book-grid"}
            />
            <text x={W - PAD.right + 6} y={y(tick) + 3} className="book-axis">
              {pct(tick, 2)}
            </text>
          </g>
        ))}
        {labels.map((i) => (
          <text
            key={i}
            x={x(points[i].time)}
            y={H - 6}
            textAnchor={
              i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"
            }
            className="book-axis"
          >
            {clock(points[i].time)}
          </text>
        ))}
        <path d={area} className="book-area" />
        <path d={bench} className="book-line-bench" />
        <path d={book} className="book-line-book" />
        <line
          x1={x(at.time)}
          x2={x(at.time)}
          y1={PAD.top}
          y2={H - PAD.bottom}
          className="book-cursor"
        />
        {at.percent != null ? (
          <circle
            cx={x(at.time)}
            cy={y(at.percent)}
            r={3.5}
            className="book-dot"
          />
        ) : null}
        {at.bench != null ? (
          <circle
            cx={x(at.time)}
            cy={y(at.bench)}
            r={3}
            className="book-dot-bench"
          />
        ) : null}
      </svg>
    </div>
  );
}

export function BookIntraday({
  bookId,
  benchmark,
}: {
  bookId?: string;
  benchmark: string;
}) {
  const query = new URLSearchParams({ benchmark });
  if (bookId) query.set("bookId", bookId);
  const { data, error, isLoading } = useSWR<Response>(
    `/api/portfolio/intraday?${query}`,
    api,
    { refreshInterval: 60_000, keepPreviousData: true },
  );
  if (!data)
    return (
      <>
        <Failure error={error} />
        {isLoading ? (
          <p className="book-none">Pricing the session bar by bar…</p>
        ) : null}
      </>
    );
  const last = data.points.at(-1);
  const percent = last?.percent ?? null;
  const benchMove = last?.bench ?? null;
  const excess =
    percent != null && benchMove != null ? percent - benchMove : null;
  const left = [
    ...data.missing.map((item) => `${item.symbol} (${item.reason})`),
    ...data.omitted.map((symbol) => `${symbol} (over the symbol limit)`),
  ];
  return (
    <div
      className="book-performance-body"
      data-loading={isLoading || undefined}
    >
      <Failure error={error} />
      <dl className="book-perf-stats">
        <div>
          <dt>Today · {data.base}</dt>
          <dd className={tone(data.dayChange)}>
            {signedAmount(data.dayChange)}
          </dd>
        </div>
        <div>
          <dt>Today</dt>
          <dd className={tone(percent)}>{pct(percent)}</dd>
        </div>
        <div>
          <dt>{data.benchmark}</dt>
          <dd className={tone(benchMove)}>{pct(benchMove)}</dd>
        </div>
        <div>
          <dt>Excess</dt>
          <dd className={tone(excess)}>{pct(excess)}</dd>
        </div>
        <div>
          <dt>Gross capital at work</dt>
          <dd>{compact(data.dayBase)}</dd>
        </div>
      </dl>
      <Chart data={data} />
      <footer className="section-foot">
        <span>
          Session P&amp;L from 5-minute bars, in {data.base}, against the
          previous close and FX rate. Trades dated today count from their fill
          price for the whole session.
        </span>
        <span>
          {left.length ? `Left out: ${left.join(", ")} · ` : ""}
          {data.sessions.length ? `Session ${data.sessions.join(", ")} · ` : ""}
          {data.source}
        </span>
      </footer>
    </div>
  );
}
