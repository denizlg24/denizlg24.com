"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { exposureOf } from "@/lib/portfolio";
import {
  activeWeights,
  attribution,
  type BenchmarkSectors,
  type Catalyst,
  catalysts,
  concentration,
  type ExposureKey,
  exposures,
  type Holding,
  type HoldingProfile,
  harmonicPE,
  posture,
  scaleProfile,
  weighted,
} from "@/lib/portfolio-analytics";
import { amount, compact, today, tone } from "@/lib/utils";
import { api, Failure, SymbolLink, signed } from "../shared";
import { BookPerformance } from "./performance";

export type ProfilesData = { profiles: HoldingProfile[]; fetchedAt: string };

const PROFILE_BATCH = 60;

/** Profiles for every symbol, fetched in batches the API accepts. */
export function useProfiles(symbols: string[]) {
  const key = [...new Set(symbols)].sort().join(",");
  const { data, error, isLoading } = useSWR<ProfilesData>(
    key ? ["profiles", key] : null,
    async () => {
      const list = key.split(",");
      const batches = Array.from(
        { length: Math.ceil(list.length / PROFILE_BATCH) },
        (_, index) =>
          list.slice(index * PROFILE_BATCH, (index + 1) * PROFILE_BATCH),
      );
      const results = await Promise.all(
        batches.map((batch) =>
          api<ProfilesData>(
            `/api/profiles?symbols=${encodeURIComponent(batch.join(","))}`,
          ),
        ),
      );
      return {
        profiles: results.flatMap((result) => result.profiles),
        fetchedAt: results.map((result) => result.fetchedAt).sort()[0],
      };
    },
    { revalidateOnFocus: false, dedupingInterval: 10 * 60_000 },
  );
  const profiles = useMemo(
    () => new Map(data?.profiles.map((item) => [item.symbol, item])),
    [data],
  );
  return { profiles, error, isLoading, fetchedAt: data?.fetchedAt };
}

const exposureTabs: { key: ExposureKey; label: string }[] = [
  { key: "sector", label: "Sector" },
  { key: "country", label: "Country" },
  { key: "asset", label: "Asset" },
  { key: "size", label: "Size" },
];
const windows = [14, 30, 60, 90] as const;

const pct = (value: number | null | undefined, digits = 1) =>
  value == null ? "—" : `${value.toFixed(digits)}%`;
const bps = (value: number) =>
  `${value > 0 ? "+" : ""}${Math.round(value).toLocaleString("en-US")} bp`;

function Metric({
  label,
  value,
  sub,
  className,
}: {
  label: string;
  value: string;
  sub?: string;
  className?: string;
}) {
  return (
    <div className="book-metric">
      <dt>{label}</dt>
      <dd className={className}>{value}</dd>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}

function daysUntil(date: string) {
  const start = new Date(`${today()}T00:00:00Z`).getTime();
  return Math.round((new Date(`${date}T00:00:00Z`).getTime() - start) / 864e5);
}

function CatalystRow({
  item,
  select,
}: {
  item: Catalyst;
  select: (symbol: string) => void;
}) {
  const days = daysUntil(item.date);
  const when = new Date(`${item.date}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return (
    <li className="book-event" data-kind={item.kind}>
      <time dateTime={item.date}>
        {when}
        <small>{days === 0 ? "today" : `in ${days}d`}</small>
      </time>
      <SymbolLink symbol={item.symbol} select={select} />
      <span className="book-event-kind">
        {item.kind === "earnings" ? "Earnings" : "Ex-dividend"}
      </span>
      <span className="book-event-detail">{item.detail ?? ""}</span>
      <span className="num">{pct(item.weight)}</span>
    </li>
  );
}

export function BookOverview({
  units,
  bookId,
  holdings,
  currency,
  select,
}: {
  /** Quote-to-position unit factor per symbol (pence quotes for pound positions). */
  units?: Map<string, number>;
  bookId?: string;
  holdings: Holding[];
  currency: string;
  select: (symbol: string) => void;
}) {
  const fetched = useProfiles(holdings.map((item) => item.symbol));
  const { error, isLoading, fetchedAt } = fetched;
  const profiles = useMemo(
    () =>
      new Map(
        [...fetched.profiles].map(([symbol, profile]) => [
          symbol,
          scaleProfile(profile, units?.get(symbol) ?? 1),
        ]),
      ),
    [fetched.profiles, units],
  );
  const [lens, setLens] = useState<ExposureKey>("sector");
  const [horizon, setHorizon] = useState<(typeof windows)[number]>(60);
  const exposure = exposureOf(holdings.map((item) => item.marketValue));
  const nav = exposure.net;
  const shape = concentration(holdings);
  const beta = weighted(holdings, (symbol) => profiles.get(symbol)?.beta);
  const dividend = weighted(
    holdings,
    (symbol) => profiles.get(symbol)?.dividendYield,
  );
  const pe = harmonicPE(holdings, profiles);
  const trend = posture(holdings, profiles);
  const day = attribution(holdings);
  const buckets = exposures(holdings, profiles, lens);
  const events = catalysts(holdings, profiles, today(), horizon);
  const widest = Math.max(1, ...day.rows.map((row) => Math.abs(row.bps)));
  const topBucket = Math.max(
    1,
    ...buckets.map((item) => Math.abs(item.weight)),
  );
  const benchmark = useSWR<BenchmarkSectors>(
    lens === "sector" ? "/api/benchmark" : null,
    api,
    { revalidateOnFocus: false, dedupingInterval: 3_600_000 },
  );
  const active = benchmark.data
    ? activeWeights(buckets, benchmark.data.weights)
    : [];
  const topActive = Math.max(
    1,
    ...active.flatMap((row) => [Math.abs(row.book), row.benchmark]),
  );
  const income =
    dividend.value != null
      ? exposure.gross * dividend.value * (dividend.coverage / 100)
      : null;
  const ready = profiles.size > 0;

  return (
    <div className="book-overview">
      <dl className="book-metrics">
        <Metric
          label="Beta"
          value={beta.value == null ? "—" : beta.value.toFixed(2)}
          sub={ready ? `${Math.round(beta.coverage)}% covered` : "…"}
        />
        <Metric
          label="Effective positions"
          value={shape.effective ? shape.effective.toFixed(1) : "—"}
          sub={`of ${shape.positions} held`}
        />
        <Metric
          label="Top 5"
          value={pct(shape.top5)}
          sub={
            shape.largest
              ? `${shape.largest.symbol} ${pct(shape.largest.weight)}`
              : undefined
          }
        />
        <Metric
          label="Fwd P/E"
          value={pe == null ? "—" : `${pe.toFixed(1)}×`}
          sub="Harmonic, ex negative"
        />
        <Metric
          label="Dividend yield"
          value={dividend.value == null ? "—" : pct(dividend.value * 100, 2)}
          sub={
            income != null
              ? `≈ ${compact(income)} ${currency} a year`
              : undefined
          }
        />
        <Metric
          label="Above 200-day"
          value={pct(trend.above200, 0)}
          sub={`50-day ${pct(trend.above50, 0)}`}
          className={
            trend.above200 == null
              ? undefined
              : trend.above200 >= 50
                ? "positive"
                : "negative"
          }
        />
      </dl>
      <Failure error={error} />

      <BookPerformance bookId={bookId} select={select} />

      <div className="book-split">
        <section className="book-section">
          <header>
            <h3>Today’s attribution</h3>
            <span className={tone(day.totalBps)}>
              {bps(day.totalBps)} ·{" "}
              {signed(
                holdings.reduce((sum, item) => sum + (item.dayChange ?? 0), 0),
              )}
            </span>
          </header>
          {day.rows.length ? (
            <ol className="book-bars book-diverging">
              {day.rows.map((row) => (
                <li key={row.symbol}>
                  <SymbolLink symbol={row.symbol} select={select} />
                  <span className="book-track" aria-hidden>
                    <i
                      className={row.bps >= 0 ? "gain" : "loss"}
                      style={{
                        width: `${(Math.abs(row.bps) / widest) * 50}%`,
                        [row.bps >= 0 ? "left" : "right"]: "50%",
                      }}
                    />
                  </span>
                  <span className={`num ${tone(row.bps)}`}>{bps(row.bps)}</span>
                  <span className={`num muted ${tone(row.dayChange)}`}>
                    {signed(row.dayChange)}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="book-none">No priced moves yet today.</p>
          )}
        </section>

        <section className="book-section">
          <header>
            <h3>
              Exposure
              {lens === "sector" && benchmark.data ? (
                <small className="book-vs"> vs S&amp;P 500</small>
              ) : null}
            </h3>
            <div className="seg" role="group" aria-label="Exposure by">
              {exposureTabs.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={lens === item.key}
                  onClick={() => setLens(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </header>
          {!ready && isLoading ? (
            <p className="book-none">Classifying holdings…</p>
          ) : lens === "sector" && benchmark.data ? (
            <ol className="book-bars book-active">
              {active.map((row) => {
                const bucket = buckets.find((item) => item.key === row.sector);
                return (
                  <li
                    key={row.sector}
                    title={bucket ? bucket.symbols.join(", ") : "Not held"}
                  >
                    <span className="book-label">{row.sector}</span>
                    <span className="book-track" aria-hidden>
                      <i
                        className={row.active >= 0 ? "over" : "under"}
                        style={{
                          width: `${(Math.abs(row.book) / topActive) * 100}%`,
                        }}
                      />
                      {row.benchmark ? (
                        <b
                          className="book-bench-tick"
                          style={{
                            left: `${(row.benchmark / topActive) * 100}%`,
                          }}
                        />
                      ) : null}
                    </span>
                    <span className="num">{pct(row.book)}</span>
                    <span
                      className={`num ${Math.abs(row.active) >= 5 ? "book-moved" : "muted"}`}
                    >
                      {row.active > 0 ? "+" : ""}
                      {row.active.toFixed(1)}pp
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <ol className="book-bars">
              {buckets.map((bucket) => (
                <li key={bucket.key} title={bucket.symbols.join(", ")}>
                  <span className="book-label">{bucket.key}</span>
                  <span className="book-track" aria-hidden>
                    <i
                      className={
                        Math.abs(bucket.weight) > 25 ? "heavy" : undefined
                      }
                      style={{
                        width: `${(Math.abs(bucket.weight) / topBucket) * 100}%`,
                      }}
                    />
                  </span>
                  <span
                    className="num"
                    title={
                      Math.abs(bucket.net - bucket.weight) > 0.05
                        ? `Net of shorts: ${pct(bucket.net)}`
                        : undefined
                    }
                  >
                    {pct(bucket.weight)}
                  </span>
                  <span className="num muted">{compact(bucket.value)}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <div className="book-split">
        <section className="book-section">
          <header>
            <h3>Catalysts</h3>
            <div className="seg" role="group" aria-label="Window">
              {windows.map((days) => (
                <button
                  key={days}
                  type="button"
                  aria-pressed={horizon === days}
                  onClick={() => setHorizon(days)}
                >
                  {days}d
                </button>
              ))}
            </div>
          </header>
          {events.length ? (
            <ol className="book-events">
              {events.map((item) => (
                <CatalystRow
                  key={`${item.symbol}-${item.kind}-${item.date}`}
                  item={item}
                  select={select}
                />
              ))}
            </ol>
          ) : (
            <p className="book-none">
              {ready
                ? `No earnings or ex-dividend dates in the next ${horizon} days.`
                : "Loading dates…"}
            </p>
          )}
        </section>

        <section className="book-section">
          <header>
            <h3>Posture</h3>
            <span className="muted">Price vs 52-week range and averages</span>
          </header>
          <div className="book-gauges">
            {(
              [
                ["Above 50-day", trend.above50],
                ["Above 200-day", trend.above200],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="book-gauge">
                <span>{label}</span>
                <span className="book-track" aria-hidden>
                  <i
                    className={value != null && value < 50 ? "loss" : "gain"}
                    style={{ width: `${value ?? 0}%` }}
                  />
                </span>
                <strong className="num">{pct(value, 0)}</strong>
              </div>
            ))}
          </div>
          <dl className="book-flags">
            <div>
              <dt>Near 52-week high</dt>
              <dd>
                {trend.nearHigh.length
                  ? trend.nearHigh.map((symbol) => (
                      <SymbolLink
                        key={symbol}
                        symbol={symbol}
                        select={select}
                      />
                    ))
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Near 52-week low</dt>
              <dd>
                {trend.nearLow.length
                  ? trend.nearLow.map((symbol) => (
                      <SymbolLink
                        key={symbol}
                        symbol={symbol}
                        select={select}
                      />
                    ))
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Stretched vs 200-day</dt>
              <dd>
                {trend.extended.length
                  ? trend.extended.slice(0, 6).map((item) => (
                      <span key={item.symbol} className="book-flag">
                        <SymbolLink symbol={item.symbol} select={select} />
                        <small className={tone(item.gap)}>
                          {item.gap > 0 ? "+" : ""}
                          {item.gap.toFixed(0)}%
                        </small>
                      </span>
                    ))
                  : "—"}
              </dd>
            </div>
          </dl>
        </section>
      </div>
      <footer className="section-foot">
        <span>
          Market data and company profiles
          {fetchedAt
            ? ` · as of ${new Date(fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
            : ""}
        </span>
        <span>
          {currency} book · {amount(nav)}
          {exposure.short
            ? ` net · ${amount(exposure.gross)} gross · weights and beta on gross exposure`
            : " · weights of priced positions"}
        </span>
      </footer>
    </div>
  );
}
