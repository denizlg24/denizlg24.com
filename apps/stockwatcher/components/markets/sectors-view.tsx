"use client";

import { ChevronRight } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { Segment } from "@/components/alt/market";
import { Empty } from "@/components/shared";
import {
  europeSectorFunds,
  type PerformanceWindow,
  performanceWindows,
  type Region,
  type StockRow,
  sectorFunds,
  summarize,
} from "@/lib/universe";
import { GroupScreener } from "../macro/groups";
import { GroupTable, PerformanceBars } from "./group-table";
import { type ChartItem, PerformanceCharts } from "./performance-charts";
import { CapTreemap } from "./treemap";
import {
  StockList,
  type StockListProps,
  useMemberState,
} from "./universe-list";
import { remembered } from "./use-universe";

const LARGEST = 8;
type Place = {
  sector: string | null;
  industry: string | null;
  window: PerformanceWindow;
};
const usePlace = remembered<Place>({
  sector: null,
  industry: null,
  window: "1D",
});
const windowOptions = performanceWindows.map(
  (window) => [window, window] as const,
);

type SectorsProps = StockListProps & { rows: StockRow[]; region: Region };
const useSource = remembered<"universe" | "market">("universe");

/** Finviz's groups cover the whole market, so they need no universe. */
export function SectorSource({ children }: { children: ReactNode }) {
  const [source, setSource] = useSource();
  return (
    <>
      <div className="mkt-source">
        <Segment
          label="Stocks counted"
          value={source}
          onChange={setSource}
          options={[
            ["universe", "This universe"],
            ["market", "Whole market"],
          ]}
        />
      </div>
      {source === "market" ? <GroupScreener /> : children}
    </>
  );
}

/** Sectors of the universe, and inside one its industries and stocks. */
export function SectorsView({ rows, region, ...props }: SectorsProps) {
  const european = region === "europe";
  const [place, setPlace] = usePlace();
  const [members, setMembers] = useMemberState();
  const { window } = place;
  const sectors = useMemo(() => summarize(rows, "sector"), [rows]);
  const sector = sectors.some((item) => item.name === place.sector)
    ? place.sector
    : null;
  const inSector = useMemo(
    () => (sector ? rows.filter((row) => row.sector === sector) : rows),
    [rows, sector],
  );
  const industries = useMemo(
    () => (sector ? summarize(inSector, "industry") : []),
    [inSector, sector],
  );
  const industry =
    sector && industries.some((item) => item.name === place.industry)
      ? place.industry
      : null;
  const shown = useMemo(
    () =>
      industry ? inSector.filter((row) => row.industry === industry) : inSector,
    [inSector, industry],
  );
  const largest = useMemo(
    () =>
      shown
        .toSorted((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0))
        .slice(0, LARGEST)
        .map(
          (row): ChartItem => ({
            symbol: row.symbol,
            label: row.symbol,
            detail: row.name,
          }),
        ),
    [shown],
  );
  const funds = useMemo(
    () =>
      sectors.flatMap(({ name }): ChartItem[] => {
        const symbol = (european ? europeSectorFunds : sectorFunds)[name];
        return symbol ? [{ symbol, label: name, detail: symbol }] : [];
      }),
    [sectors, european],
  );
  const openSector = (name: string | null) =>
    setPlace({ ...place, sector: name, industry: null });
  const openIndustry = (name: string | null) =>
    setPlace({
      ...place,
      sector,
      industry: name === industry ? null : name,
    });
  if (!sectors.length)
    return (
      <Empty title="No sectors to show">
        This universe keeps no stock with a sector. Loosen its filters.
      </Empty>
    );
  const unsorted = rows.filter((row) => !row.sector).length;
  const subject = industry ?? sector;
  const prices =
    window === "1D"
      ? "5-minute prices against the previous close."
      : window === "1W"
        ? "30-minute prices over the last five sessions."
        : "Daily closes, dividends included.";
  const picker = (
    <Segment
      label="Window"
      value={window}
      options={windowOptions}
      onChange={(next) => setPlace({ ...place, window: next })}
    />
  );
  return (
    <div className="mkt-sectors">
      <section className="section mkt-groups">
        <header className="section-head">
          <div>
            {sector ? (
              <nav className="mkt-path" aria-label="Sector">
                <button type="button" onClick={() => openSector(null)}>
                  All sectors
                </button>
                <ChevronRight aria-hidden />
                <h2>{sector}</h2>
              </nav>
            ) : (
              <h2>Sectors</h2>
            )}
            <p>
              {sector
                ? "Industries in this sector. Select one to narrow everything below."
                : "Select a sector for its industries and stocks."}
            </p>
          </div>
        </header>
        <GroupTable
          key={sector ?? "all"}
          groups={sector ? industries : sectors}
          by={sector ? "Industry" : "Sector"}
          selected={industry ?? undefined}
          select={sector ? openIndustry : openSector}
        />
        <p className="term-source">
          Returns are weighted by market cap at the start of each window, worked
          back from today’s caps
          {region === "us" ? "" : " in each stock’s own currency"}. Only today’s
          members count, so stocks that failed or left are missing and longer
          windows read high.
          {unsorted && !sector
            ? ` ${unsorted} stocks have no sector and are left out.`
            : ""}
        </p>
      </section>
      <div className="mkt-window">
        {industry ? <span className="chip active">{industry}</span> : null}
        {picker}
      </div>
      <div className="mkt-pair">
        <section className="section">
          <header className="section-head">
            <div>
              <h2>{subject ? `${subject} map` : "Map"}</h2>
              <p>Sized by market cap, tinted by {window} return</p>
            </div>
          </header>
          <CapTreemap
            rows={shown}
            by={industry ? undefined : sector ? "industry" : "sector"}
            window={window}
            limit={sector ? 150 : 320}
            select={props.select}
            selectGroup={sector ? openIndustry : openSector}
          />
        </section>
        <section className="section">
          <header className="section-head">
            <div>
              <h2>{window} performance</h2>
              <p>{sector ? "Industries" : "Sectors"}, best first</p>
            </div>
          </header>
          <div className="perf-scroll">
            <PerformanceBars
              groups={sector ? industries : sectors}
              window={window}
              select={sector ? openIndustry : openSector}
            />
          </div>
        </section>
      </div>
      <section className="section">
        <header className="section-head">
          <div>
            <h2>
              {subject ? `Largest in ${subject}` : "Sector funds"} · {window}
            </h2>
            <p>
              {subject
                ? `${prices} Each small chart has its own scale.`
                : `${
                    european
                      ? "iShares STOXX Europe 600 funds in euros stand in for the sectors, matched to the nearest one: banks for financials, cars for cyclical and food for defensive goods."
                      : "Select Sector SPDR funds stand in for the sectors. They hold S&P 500 members only, so they can differ from the table."
                  } ${prices} One scale across the small charts.`}
            </p>
          </div>
        </header>
        <PerformanceCharts
          key={`${subject}:${window}`}
          items={subject ? largest : funds}
          window={window}
          shared={!subject}
          select={(item) =>
            subject ? props.select(item.symbol) : openSector(item.label)
          }
        />
      </section>
      {sector ? (
        <section className="section">
          <header className="section-head">
            <div>
              <h2>Stocks in {subject}</h2>
              <p>{shown.length} in this universe</p>
            </div>
          </header>
          <StockList
            rows={shown}
            view={members}
            onView={setMembers}
            file={`${subject}`.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}
            label={`Stocks in ${subject}`}
            {...props}
          />
        </section>
      ) : null}
    </div>
  );
}
