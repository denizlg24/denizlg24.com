"use client";

import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import useSWR from "swr";
import { Gate, Provenance, Segment, useAlt } from "@/components/alt/market";
import { ScopeNote, useScope } from "@/components/markets/universe-scope";
import { remembered } from "@/components/markets/use-universe";
import { api, Empty, Failure, Loading, SymbolLink } from "@/components/shared";
import type {
  Dividends,
  Release,
  Releases,
  Report,
  Reports,
} from "@/lib/alt/calendar/types";
import type { EarningsEvent } from "@/lib/calendar";
import type { Workspace } from "@/lib/models";
import type { SecurityFunction } from "@/lib/terminal";
import { tickerKey } from "@/lib/universe";
import { amount, compact, percent, tone } from "@/lib/utils";

type Calendar = {
  dates: string[];
  events: EarningsEvent[];
  totals: Record<string, number>;
  failed: string[];
  fomc: string[];
};
type View = "earnings" | "season" | "economy" | "dividends";
const views: readonly (readonly [View, string])[] = [
  ["earnings", "Earnings"],
  ["season", "Season preview"],
  ["economy", "Economy"],
  ["dividends", "Dividends"],
];
const useView = remembered<View>("earnings");
const MINUTE = 60_000;

/** The date in New York, where every one of these calendars is kept. */
const newYork = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
});
const today = () => newYork.format(new Date());
const shift = (iso: string, days: number) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
/** Monday of the week `offset` weeks away; a weekend looks ahead to the next one. */
function monday(offset: number) {
  const now = today();
  const day = (new Date(`${now}T12:00:00Z`).getUTCDay() + 6) % 7;
  return shift(now, (day > 4 ? 7 - day : -day) + offset * 7);
}
const weekdays = (from: string) =>
  [0, 1, 2, 3, 4].map((day) => shift(from, day));
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const dayName = (iso: string) => dayFormat.format(new Date(`${iso}T12:00:00Z`));
const usd = (value: number | null) =>
  value === null ? "—" : `$${compact(value)}`;

type Props = {
  watchlists: Workspace["watchlists"];
  trades: Workspace["trades"];
  open: (symbol: string, fn: SecurityFunction) => void;
};
type Scope = "universe" | "mine";

export function EarningsCalendar(props: Props) {
  const [view, setView] = useView();
  const [week, setWeek] = useState(0);
  const [scope, setScope] = useState<Scope>("universe");
  const [query, setQuery] = useState("");
  const { watchlists, trades } = props;
  const mine = useMemo(
    () =>
      new Set(
        [
          ...watchlists.flatMap((list) => list.symbols),
          ...trades.map((trade) => trade.symbol),
        ].map(tickerKey),
      ),
    [watchlists, trades],
  );
  const from = monday(week);
  const needle = query.trim().toLowerCase();
  const list: ListProps = {
    from,
    open: props.open,
    mine,
    scope,
    matches: (item) =>
      !needle ||
      item.symbol.toLowerCase().includes(needle) ||
      item.name.toLowerCase().includes(needle),
  };
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <div className="row-actions">
          <Segment
            label="Calendar"
            value={view}
            onChange={setView}
            options={views}
          />
          {view === "season" ? null : (
            <>
              <button
                type="button"
                className="chip"
                aria-label="Previous week"
                onClick={() => setWeek(week - 1)}
              >
                <ChevronLeft size={13} />
              </button>
              <strong className="evts-week">Week of {dayName(from)}</strong>
              <button
                type="button"
                className="chip"
                aria-label="Next week"
                onClick={() => setWeek(week + 1)}
              >
                <ChevronRight size={13} />
              </button>
              {week ? (
                <button
                  type="button"
                  className="chip"
                  onClick={() => setWeek(0)}
                >
                  This week
                </button>
              ) : null}
            </>
          )}
          {view === "economy" ? null : (
            <>
              <Segment
                label="Companies"
                value={scope}
                onChange={setScope}
                options={[
                  ["universe", "Universe"],
                  ["mine", "My symbols"],
                ]}
              />
              <input
                className="studio-select"
                placeholder="Filter"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Filter companies"
              />
            </>
          )}
        </div>
      </div>
      {view === "earnings" ? <EarningsWeek {...list} /> : null}
      {view === "season" ? <Season {...list} /> : null}
      {view === "economy" ? <Economy key={from} from={from} /> : null}
      {view === "dividends" ? <DividendWeek key={from} {...list} /> : null}
    </div>
  );
}

type Listed = { symbol: string; name: string };
type ListProps = {
  from: string;
  open: Props["open"];
  mine: Set<string>;
  scope: Scope;
  matches: (item: Listed) => boolean;
};

/** The rows in the chosen scope, before the text filter. */
function useScoped({ scope, mine }: Pick<ListProps, "scope" | "mine">) {
  const universe = useScope();
  return <T extends Listed>(rows: T[]) =>
    scope === "mine"
      ? rows.filter((row) => mine.has(tickerKey(row.symbol)))
      : universe.pick(rows, (row) => row.symbol);
}

const timeLabels = { before: "BMO", after: "AMC", unknown: "—" } as const;

/** What a report brought, or what is expected of it. */
function Figure({
  label,
  forecast,
  actual,
  surprise,
  format,
}: {
  label: string;
  forecast: number | null;
  actual: number | null;
  surprise: number | null;
  format: (value: number | null) => string;
}) {
  if (forecast === null && actual === null) return null;
  return (
    <span className="evts-figure">
      <small>{label}</small>{" "}
      {actual === null ? (
        <>{format(forecast)} est.</>
      ) : (
        <>
          <b>{format(actual)}</b>
          {surprise === null ? null : (
            <span
              className={tone(surprise)}
              title={`Against a forecast of ${format(forecast)}`}
            >
              {" "}
              {percent(surprise)}
            </span>
          )}
        </>
      )}
    </span>
  );
}

type Reported = Omit<Report, "industry">;

function ReportRow({
  event,
  own,
  open,
}: {
  event: Reported;
  own: boolean;
  open: Props["open"];
}) {
  return (
    <li data-mine={own || undefined}>
      <button
        type="button"
        className="security-link"
        onClick={() => open(event.symbol, "ERN")}
        title={event.name}
      >
        {event.symbol}
      </button>
      <span className="evts-time" data-time={event.time}>
        {timeLabels[event.time]}
      </span>
      <span className="evts-name" title={event.name}>
        {event.name}
      </span>
      <span className="evts-line">
        <Figure
          label="EPS"
          forecast={event.epsForecast}
          actual={event.epsActual}
          surprise={event.epsSurprise}
          format={amount}
        />
        <Figure
          label="Sales"
          forecast={event.salesForecast}
          actual={event.salesActual}
          surprise={event.salesSurprise}
          format={usd}
        />
        {event.reaction === null ? (
          <span className="muted">
            {usd(event.marketCap)}
            {event.estimated ? " · date est." : ""}
          </span>
        ) : (
          <span
            className={`evts-reaction ${tone(event.reaction)}`}
            title="Share price move in the session after the report"
          >
            {percent(event.reaction)}
          </span>
        )}
      </span>
    </li>
  );
}

function ReportDay({
  date,
  events,
  total,
  tag,
  failed,
  mine,
  open,
}: {
  date: string;
  events: Reported[];
  total?: number;
  tag?: ReactNode;
  failed?: boolean;
  mine: Set<string>;
  open: Props["open"];
}) {
  return (
    <section className="evts-day" data-today={date === today() || undefined}>
      <h3>
        {dayName(date)}
        <small>
          {events.length}
          {total && total > events.length ? ` of ${total}` : ""}
        </small>
        {tag}
      </h3>
      {failed ? (
        <p className="muted">Unavailable</p>
      ) : events.length ? (
        <ul>
          {events.map((event) => (
            <ReportRow
              key={event.symbol}
              event={event}
              own={mine.has(tickerKey(event.symbol))}
              open={open}
            />
          ))}
        </ul>
      ) : (
        <Empty title="No reports" />
      )}
    </section>
  );
}

const bySize = (a: Reported, b: Reported) =>
  (b.marketCap ?? 0) - (a.marketCap ?? 0);

function EarningsWeek({ from, open, mine, scope, matches }: ListProps) {
  const inScope = useScoped({ scope, mine });
  const { state } = useScope();
  const { data, error, isLoading, mutate } = useSWR<Calendar>(
    `/api/calendar?${new URLSearchParams({ from, days: "5" })}`,
    api,
    {
      revalidateOnFocus: false,
      keepPreviousData: true,
      refreshInterval: 15 * MINUTE,
    },
  );
  /** Companies due that day by the universe's own dates, which the calendars may leave out. */
  const all = useMemo(() => {
    if (!data) return [];
    const events: Reported[] = [...data.events];
    const known = new Set(events.map((event) => event.symbol));
    for (const row of state.data?.rows ?? [])
      if (
        row.earnings &&
        data.dates.includes(row.earnings) &&
        row.currency === undefined &&
        !known.has(row.symbol)
      )
        events.push({
          symbol: row.symbol,
          name: row.name,
          date: row.earnings,
          time: "unknown",
          estimated: true,
          marketCap: row.marketCap,
          epsForecast: null,
          epsActual: null,
          epsSurprise: null,
          salesForecast: null,
          salesActual: null,
          salesSurprise: null,
          reaction: null,
        });
    return events.sort(bySize);
  }, [data, state.data]);
  const scoped = inScope(all);
  const events = scoped.filter(matches);
  const fomc = (data?.fomc ?? []).filter((date) => date >= today()).slice(0, 3);
  return (
    <>
      {fomc.length ? (
        <p className="evts-fomc">
          <b>FOMC decisions</b> {fomc.map(dayName).join(" · ")}{" "}
          <a
            href="https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
            target="_blank"
            rel="noreferrer"
          >
            Fed calendar <ExternalLink size={11} aria-hidden />
          </a>
        </p>
      ) : null}
      <Failure error={error} retry={() => void mutate()} />
      {isLoading && !data ? (
        <Loading message="Loading earnings calendar" />
      ) : data ? (
        <div className="evts-grid">
          {data.dates.map((date) => (
            <ReportDay
              key={date}
              date={date}
              events={events.filter((event) => event.date === date)}
              total={data.totals[date]}
              failed={data.failed.includes(date)}
              tag={
                data.fomc.includes(date) ? (
                  <span className="evts-tag">FOMC</span>
                ) : null
              }
              mine={mine}
              open={open}
            />
          ))}
        </div>
      ) : null}
      {scope === "universe" ? (
        <ScopeNote shown={scoped.length} total={all.length} noun="reports" />
      ) : null}
      <p className="term-source">
        US earnings from Finviz, which lists the 50 largest companies a day, and
        from Nasdaq and Yahoo Finance. BMO is before the open, AMC after the
        close. After a report the colored figures are the surprise against the
        forecast, and the last one is the share price move that followed. Click
        a ticker for its earnings page.
      </p>
    </>
  );
}

function Season({ open, mine, scope, matches }: ListProps) {
  const inScope = useScoped({ scope, mine });
  const state = useAlt<Reports>("calendar.season", {}, 30 * MINUTE);
  return (
    <Gate state={state}>
      {(result) => {
        const { reports, totals } = result.data;
        const scoped = inScope(reports);
        const events = scoped.filter(matches).sort(bySize);
        const dates = [...new Set(events.map((event) => event.date))].sort();
        const due = reports.map((report) => report.date).sort();
        const reported = reports.filter(
          (report) => report.epsActual !== null,
        ).length;
        const [first] = due;
        return (
          <>
            <p className="evts-fomc">
              {first ? (
                <>
                  <b>
                    {dayName(first)} to {dayName(due.at(-1) ?? first)}
                  </b>{" "}
                  {reports.length} of the largest companies
                  {reported ? `, ${reported} reported` : ""}
                </>
              ) : null}
            </p>
            {dates.length ? (
              <div className="evts-grid">
                {dates.map((date) => (
                  <ReportDay
                    key={date}
                    date={date}
                    events={events.filter((event) => event.date === date)}
                    total={totals[date]}
                    mine={mine}
                    open={open}
                  />
                ))}
              </div>
            ) : (
              <Empty title="No reports in this scope" />
            )}
            {scope === "universe" ? (
              <ScopeNote
                shown={scoped.length}
                total={reports.length}
                noun="reports"
              />
            ) : null}
            <Provenance
              result={result}
              detail="the season’s most important reports; the second count is every company due that day"
            />
          </>
        );
      }}
    </Gate>
  );
}

const importances = [
  ["1", "All"],
  ["2", "Medium and high"],
  ["3", "High"],
] as const;
const importanceNames = ["", "Low", "Medium", "High"];

/** Whether the figure beat its forecast, in the direction that is good for the economy. */
function outcome({ actual, forecast, higherIsBetter }: Release) {
  if (!actual || !forecast || higherIsBetter === null) return "";
  const value = (text: string) => Number(text.replace(/[^0-9.-]/g, ""));
  const gap = value(actual) - value(forecast);
  if (!gap || Number.isNaN(gap)) return "";
  return gap > 0 === higherIsBetter ? "positive" : "negative";
}

function Economy({ from }: { from: string }) {
  const [least, setLeast] = useState<(typeof importances)[number][0]>("2");
  const state = useAlt<Releases>(
    "calendar.economic",
    { date: from },
    5 * MINUTE,
  );
  const dates = weekdays(from);
  return (
    <>
      <div className="term-toolbar">
        <Segment
          label="Importance"
          value={least}
          onChange={setLeast}
          options={importances}
        />
      </div>
      <Gate state={state}>
        {(result) => {
          const releases = result.data.releases.filter(
            (release) => release.importance >= Number(least) || release.allDay,
          );
          const days = dates.flatMap((date) => {
            const items = releases
              .filter((release) => release.date.startsWith(date))
              .sort((a, b) => a.date.localeCompare(b.date));
            return items.length ? [{ date, items }] : [];
          });
          return (
            <>
              {days.length ? (
                <div className="desk-table-wrap">
                  <table className="data-table term-table text-table">
                    <thead>
                      <tr>
                        <th>New York</th>
                        <th>Release</th>
                        <th>For</th>
                        <th>Importance</th>
                        <th className="num">Actual</th>
                        <th className="num">Forecast</th>
                        <th className="num">Previous</th>
                      </tr>
                    </thead>
                    {days.map(({ date, items }) => (
                      <tbody key={date}>
                        <tr className="group-row">
                          <th colSpan={7}>
                            {dayName(date)}
                            {date === today() ? " · today" : ""}
                          </th>
                        </tr>
                        {items.map((release) => (
                          <tr key={release.id}>
                            <td className="muted">
                              {release.allDay
                                ? "All day"
                                : release.date.slice(11, 16)}
                            </td>
                            <td>{release.event}</td>
                            <td className="muted">{release.period ?? ""}</td>
                            <td
                              className={
                                release.importance >= 3 ? "term-key" : "muted"
                              }
                            >
                              {release.allDay
                                ? ""
                                : importanceNames[release.importance]}
                            </td>
                            <td className="num">
                              <b className={outcome(release)}>
                                {release.actual ?? "—"}
                              </b>
                            </td>
                            <td className="num">{release.forecast ?? "—"}</td>
                            <td className="num">{release.previous ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    ))}
                  </table>
                </div>
              ) : (
                <Empty title="No releases of this importance this week" />
              )}
              <Provenance
                result={result}
                detail="US releases, New York time; a colored figure came in better or worse for the economy than forecast"
              />
            </>
          );
        }}
      </Gate>
    </>
  );
}

function DividendWeek({ from, open, mine, scope, matches }: ListProps) {
  const inScope = useScoped({ scope, mine });
  const dates = weekdays(from);
  const [date, setDate] = useState(
    dates.find((day) => day === today()) ?? dates[0] ?? from,
  );
  const state = useAlt<Dividends>("calendar.dividends", { date });
  return (
    <>
      <div className="term-toolbar">
        <Segment
          label="Ex-dividend day"
          value={date}
          onChange={setDate}
          options={dates.map((day) => [day, dayName(day)] as const)}
        />
      </div>
      <Gate state={state}>
        {(result) => {
          const { dividends, totals } = result.data;
          const scoped = inScope(dividends);
          const rows = scoped
            .filter(matches)
            .sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
          const total = totals[date] ?? dividends.length;
          return (
            <>
              {rows.length ? (
                <div className="desk-table-wrap">
                  <table className="data-table term-table text-table">
                    <thead>
                      <tr>
                        <th>Ticker</th>
                        <th>Name</th>
                        <th className="num">Dividend</th>
                        <th className="num">Special</th>
                        <th className="num">Yield</th>
                        <th className="num">Size</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr
                          key={row.symbol}
                          data-mine={
                            mine.has(tickerKey(row.symbol)) || undefined
                          }
                        >
                          <td>
                            <SymbolLink
                              symbol={row.symbol}
                              select={(symbol) => open(symbol, "DVD")}
                            />
                          </td>
                          <td>{row.name}</td>
                          <td className="num">
                            {row.amount ? `$${amount(row.amount)}` : "—"}
                          </td>
                          <td className="num">
                            {row.special ? `$${amount(row.special)}` : "—"}
                          </td>
                          <td className="num">
                            {row.yield === null ? "—" : `${amount(row.yield)}%`}
                          </td>
                          <td className="num">{usd(row.size)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="No ex-dividend dates in this scope" />
              )}
              {scope === "universe" ? (
                <ScopeNote
                  shown={scoped.length}
                  total={dividends.length}
                  noun="payers"
                />
              ) : null}
              <Provenance
                result={result}
                detail={
                  total > dividends.length
                    ? `${total} go ex-dividend that day and Finviz gives ${dividends.length} of them, so some are missing`
                    : "shares bought on the day or later miss the payment"
                }
              />
            </>
          );
        }}
      </Gate>
    </>
  );
}
