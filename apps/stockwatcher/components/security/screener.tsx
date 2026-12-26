"use client";

import { useMemo, useState } from "react";
import { Segment } from "@/components/alt/market";
import { sortStocks } from "@/components/markets/columns";
import { FilterFields } from "@/components/markets/filter-fields";
import { UniverseGate, UniverseSource } from "@/components/markets/provenance";
import {
  StockList,
  type StockListProps,
  useScreenState,
} from "@/components/markets/universe-list";
import {
  remembered,
  type UniverseData,
  useUniverse,
} from "@/components/markets/use-universe";
import { Change } from "@/components/shared";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import {
  lookbackKeys,
  type Range,
  runScreen,
  type Screen,
} from "@/lib/screens";
import { yahooSector } from "@/lib/sectors";
import {
  applyUniverse,
  type FilterMetric,
  fundamentalKeys,
  parseAmount,
  summarize,
  type UniverseFilter,
  universeFilterSchema,
} from "@/lib/universe";

const empty: Range = ["", ""];
const blank: Screen = {
  name: "",
  sectors: [],
  query: "",
  price: empty,
  day: empty,
  period: empty,
  position: empty,
  turnover: "",
  lookback: "YTD",
};
const anyFilter = universeFilterSchema.parse({});
const builtIns: Screen[] = [
  { ...blank, name: "Near 52-week highs", position: ["95", ""] },
  { ...blank, name: "Near 52-week lows", position: ["", "5"] },
  { ...blank, name: "Today's big movers", day: ["3", ""] },
  { ...blank, name: "Today's big decliners", day: ["", "-3"] },
  { ...blank, name: "YTD laggards", period: ["", "-15"] },
  {
    ...blank,
    name: "Liquid momentum",
    period: ["20", ""],
    turnover: "1000000000",
  },
  {
    ...blank,
    name: "Unusual volume",
    filter: { ...anyFilter, relativeVolume: { min: 2, max: null } },
  },
  {
    ...blank,
    name: "Large, cheap and paying",
    filter: {
      ...anyFilter,
      marketCap: { min: 10e9, max: null },
      forwardPE: { min: 0, max: 15 },
      dividendYield: { min: 3, max: null },
    },
  },
  {
    ...blank,
    name: "Growing and profitable",
    filter: {
      ...anyFilter,
      revenueGrowth: { min: 20, max: null },
      operatingMargin: { min: 15, max: null },
      fcfMargin: { min: 10, max: null },
    },
  },
  {
    ...blank,
    name: "High return, low debt",
    filter: {
      ...anyFilter,
      returnOnCapital: { min: 20, max: null },
      debtToEquity: { min: 0, max: 0.5 },
    },
  },
  {
    ...blank,
    name: "Cash rich and buying back",
    filter: {
      ...anyFilter,
      fcfYield: { min: 6, max: null },
      shareCountChange: { min: null, max: -2 },
    },
  },
  {
    ...blank,
    name: "Operating margin over 50%",
    filter: { ...anyFilter, operatingMargin: { min: 50, max: null } },
  },
];
const extraMetrics: readonly FilterMetric[] = [
  "marketCap",
  "averageVolume",
  "relativeVolume",
  "trailingPE",
  "forwardPE",
  "priceToBook",
  "dividendYield",
];
const bounded = ({ filter }: Screen, keys: readonly FilterMetric[]) =>
  filter !== undefined &&
  keys.some((key) => filter[key].min != null || filter[key].max != null);
const turnovers = [
  ["", "Any"],
  ["100000000", "100M"],
  ["500000000", "500M"],
  ["1000000000", "1B"],
  ["5000000000", "5B"],
] as const;
const lookbackOptions = lookbackKeys.map((key) => [key, key] as const);

const useScreen = remembered<Screen>(builtIns[0]);
const useScope = remembered<"universe" | "all">("universe");

function RangeField({
  label,
  value,
  onChange,
  unit,
}: {
  label: string;
  value: Range;
  onChange: (next: Range) => void;
  unit?: string;
}) {
  const bound = (index: 0 | 1, placeholder: string) => (
    <input
      className="studio-select"
      placeholder={placeholder}
      maxLength={20}
      value={value[index]}
      aria-label={`${label} ${index ? "maximum" : "minimum"}`}
      aria-invalid={parseAmount(value[index]) === undefined || undefined}
      onChange={(event) =>
        onChange(
          index
            ? [value[0], event.target.value]
            : [event.target.value, value[1]],
        )
      }
    />
  );
  return (
    <fieldset className="range-input">
      <legend>
        {label}
        {unit ? <small> {unit}</small> : null}
      </legend>
      <div>
        {bound(0, "Min")}
        {bound(1, "Max")}
      </div>
    </fieldset>
  );
}

export type ScreenerSetup = {
  universe: { name: string; filter: UniverseFilter };
  list: StockListProps;
};
type ScreenerProps = ScreenerSetup & {
  saved: Screen[];
  saveScreens: (next: Screen[]) => Promise<void>;
  correlate: (symbols: string[]) => void;
  overlay: (symbols: string[]) => void;
  refresh: boolean;
};

export function Screener(props: ScreenerProps) {
  const state = useUniverse(props.refresh);
  return (
    <UniverseGate state={state}>
      {(data) => <ScreenerView data={data} {...props} />}
    </UniverseGate>
  );
}

const everywhere = universeFilterSchema.parse({ region: "all" });

function ScreenerView({
  data,
  universe,
  list,
  correlate,
  overlay,
  saved,
  saveScreens,
}: ScreenerProps & { data: UniverseData }) {
  const [screen, setScreen] = useScreen();
  const [scope, setScope] = useScope();
  const [view, setView] = useScreenState();
  const [naming, setNaming] = useState(false);
  const rows = useMemo(
    () =>
      applyUniverse(data.rows, scope === "all" ? everywhere : universe.filter),
    [data.rows, scope, universe.filter],
  );
  const matches = useMemo(() => runScreen(rows, screen), [rows, screen]);
  const sectors = useMemo(
    () =>
      summarize(data.rows, "sector")
        .map((item) => item.name)
        .sort(),
    [data.rows],
  );
  const stats = useMemo(
    () =>
      summarize(matches, "sector").sort(
        (a, b) => (b.performance["1D"] ?? 0) - (a.performance["1D"] ?? 0),
      ),
    [matches],
  );
  const top = useMemo(
    () =>
      sortStocks(matches, view.sort)
        .slice(0, 12)
        .map((row) => row.symbol),
    [matches, view.sort],
  );
  const update = (patch: Partial<Screen>) =>
    setScreen({ ...screen, name: "", ...patch });
  const persist = (next: Screen[]) =>
    void saveScreens(next).catch(() => undefined);
  const chosen = screen.sectors.map(yahooSector);

  return (
    <div className="eqs">
      <aside className="eqs-filters" aria-label="Screen criteria">
        <label className="graph-select eqs-block">
          Screen
          <select
            className="studio-select"
            value=""
            onChange={(event) => {
              const [group, index] = event.target.value.split(":");
              const picked = (group === "saved" ? saved : builtIns)[
                Number(index)
              ];
              if (picked) setScreen(picked);
            }}
          >
            <option value="">{screen.name || "Custom"}</option>
            <optgroup label="Built in">
              {builtIns.map((item, index) => (
                <option key={item.name} value={`built:${index}`}>
                  {item.name}
                </option>
              ))}
            </optgroup>
            {saved.length ? (
              <optgroup label="Saved">
                {saved.map((item, index) => (
                  <option key={item.name} value={`saved:${index}`}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </label>
        <fieldset className="eqs-sectors">
          <legend>Sector</legend>
          {sectors.map((sector) => (
            <label key={sector}>
              <input
                type="checkbox"
                checked={chosen.includes(sector)}
                onChange={() =>
                  update({
                    sectors: chosen.includes(sector)
                      ? chosen.filter((item) => item !== sector)
                      : [...chosen, sector],
                  })
                }
              />
              {sector}
            </label>
          ))}
        </fieldset>
        <RangeField
          label="Price"
          unit="USD"
          value={screen.price}
          onChange={(price) => update({ price })}
        />
        <RangeField
          label="Day change"
          unit="%"
          value={screen.day}
          onChange={(day) => update({ day })}
        />
        <div className="eqs-period">
          <RangeField
            label="Period change"
            unit="%"
            value={screen.period}
            onChange={(period) => update({ period })}
          />
          <Segment
            label="Period"
            value={screen.lookback}
            options={lookbackOptions}
            onChange={(lookback) => update({ lookback })}
          />
        </div>
        <RangeField
          label="52-week position"
          unit="% of range"
          value={screen.position}
          onChange={(position) => update({ position })}
        />
        <label className="graph-select eqs-block">
          Min turnover
          <select
            className="studio-select"
            value={screen.turnover}
            onChange={(event) => update({ turnover: event.target.value })}
          >
            {turnovers.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
            {turnovers.some(([value]) => value === screen.turnover) ? null : (
              <option value={screen.turnover}>{screen.turnover}</option>
            )}
          </select>
        </label>
        <details className="eqs-more" open={bounded(screen, extraMetrics)}>
          <summary>Size, volume and valuation</summary>
          <FilterFields
            filter={screen.filter ?? anyFilter}
            onChange={(filter) => update({ filter })}
            only={extraMetrics}
          />
        </details>
        <details className="eqs-more" open={bounded(screen, fundamentalKeys)}>
          <summary>Growth, margins and balance sheet</summary>
          <FilterFields
            filter={screen.filter ?? anyFilter}
            onChange={(filter) => update({ filter })}
            only={fundamentalKeys}
          />
        </details>
        <div className="row-actions">
          <button
            type="button"
            className="chip"
            onClick={() => setNaming(true)}
          >
            Save
          </button>
          {naming ? (
            <PromptDialog
              title="Save screen"
              description="Saved screens sync with your workspace. Using an existing name replaces it."
              label="Name"
              initial={screen.name || "My screen"}
              maxLength={80}
              onSubmit={(name) => {
                persist(
                  [
                    ...saved.filter((item) => item.name !== name),
                    { ...screen, name },
                  ].slice(-20),
                );
                update({ name });
              }}
              onClose={() => setNaming(false)}
            />
          ) : null}
          {saved.some((item) => item.name === screen.name) ? (
            <button
              type="button"
              className="chip"
              onClick={() =>
                persist(saved.filter((item) => item.name !== screen.name))
              }
            >
              Delete
            </button>
          ) : null}
          <button
            type="button"
            className="chip"
            onClick={() => setScreen(blank)}
          >
            Reset
          </button>
        </div>
      </aside>
      <div className="term-stack eqs-results">
        <div className="term-toolbar">
          <strong className="eqs-count">
            {matches.length} <span>of {rows.length} stocks</span>
          </strong>
          <div className="row-actions">
            <Segment
              label="Stocks screened"
              value={scope}
              options={[
                ["universe", universe.name],
                ["all", "All stocks"],
              ]}
              onChange={setScope}
            />
            <button
              type="button"
              className="chip"
              disabled={top.length < 2}
              onClick={() => correlate(top)}
              title="Correlation matrix of the top 12 rows"
            >
              CORR top {Math.min(12, top.length)}
            </button>
            <button
              type="button"
              className="chip"
              disabled={!top.length}
              onClick={() => overlay(top.slice(0, 6))}
              title="Overlay the top 6 rows, rebased"
            >
              G top {Math.min(6, top.length)}
            </button>
          </div>
        </div>
        {stats.length > 1 ? (
          <ul className="eqs-sector-bar" aria-label="Day change by sector">
            {stats.map((item) => (
              <li key={item.name}>
                <button
                  type="button"
                  aria-pressed={chosen.length === 1 && chosen[0] === item.name}
                  onClick={() => update({ sectors: [item.name] })}
                >
                  <span>{item.name}</span>
                  <Change value={item.performance["1D"]} />
                  <small>{item.count}</small>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <StockList
          rows={matches}
          view={{ ...view, query: screen.query }}
          onView={(next) => {
            setView(next);
            if (next.query !== screen.query)
              update({ query: next.query.slice(0, 80) });
          }}
          file="equity-screen"
          label="Stocks matching the screen"
          {...list}
        />
        <UniverseSource data={data}>
          turnover is volume × last price · sector day change is weighted by
          market cap · growth, margins and returns are trailing twelve months
          from SEC filings
        </UniverseSource>
      </div>
    </div>
  );
}
