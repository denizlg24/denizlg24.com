"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { Input } from "@/components/ui/input";
import type { Quote, WatchPosition, Workspace } from "@/lib/models";
import { sessionOf } from "@/lib/portfolio";
import { percent, today, tone } from "@/lib/utils";
import {
  closeOn,
  type DailyClose,
  setWatchPosition,
  type WatchPrice,
  watchPerformance,
  watchWindows,
} from "@/lib/watch-performance";
import { Field, FormDialog, type Save, value } from "./forms";
import { api } from "./shared";

type List = Workspace["watchlists"][number];
type Histories = { series: { symbol: string; points: DailyClose[] }[] };

const BATCH = 30;

/** Traded (not dividend-adjusted) closes, so they compare with an entry price. */
const historyUrl = (symbols: string[], years: number) =>
  `/api/history?${new URLSearchParams({
    symbols: symbols.join(","),
    years: String(years),
    adjusted: "0",
  })}`;

/** Quotes and recent closes for the symbols a list tracks a position on. */
export function useWatchPrices(
  list: List | undefined,
  quotes: Map<string, Quote>,
) {
  const tracked = (list?.symbols ?? []).filter(
    (symbol) => list?.positions?.[symbol],
  );
  const key = tracked.toSorted().join(",");
  const { data, error } = useSWR(
    key ? ["watch-closes", key] : null,
    async () => {
      const symbols = key.split(",");
      const batches = await Promise.all(
        Array.from({ length: Math.ceil(symbols.length / BATCH) }, (_, index) =>
          api<Histories>(
            historyUrl(symbols.slice(index * BATCH, (index + 1) * BATCH), 0.2),
          ),
        ),
      );
      return new Map(
        batches.flatMap((batch) =>
          batch.series.map((item) => [item.symbol, item.points] as const),
        ),
      );
    },
    { revalidateOnFocus: false, dedupingInterval: 15 * 60_000 },
  );
  const prices = new Map<string, WatchPrice>(
    tracked.flatMap((symbol) => {
      const quote = quotes.get(symbol);
      return quote
        ? [
            [
              symbol,
              {
                price: quote.price,
                previous: quote.previous,
                session: sessionOf(quote),
                closes: data?.get(symbol),
              },
            ] as const,
          ]
        : [];
    }),
  );
  return { prices, error };
}

const windowLabels = {
  since: "Since entry",
  day: "1D",
  week: "1W",
  month: "1M",
} as const;
const legLabels = { all: "Overall", long: "Long leg", short: "Short leg" };

export function WatchSummaryTable({
  list,
  prices,
}: {
  list: List;
  prices: Map<string, WatchPrice>;
}) {
  const summary = useMemo(() => watchPerformance(list, prices), [list, prices]);
  if (!summary.all.count) return null;
  return (
    <div className="watch-summary">
      <table className="data-table">
        <thead>
          <tr>
            <th>Equal-weighted</th>
            <th className="num">Tracked</th>
            {watchWindows.map((window) => (
              <th className="num" key={window}>
                {windowLabels[window]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(["all", "long", "short"] as const).map((key) => (
            <tr key={key}>
              <td>{legLabels[key]}</td>
              <td className="num muted">{summary[key].count}</td>
              {watchWindows.map((window) => (
                <td
                  className={`num ${tone(summary[key][window])}`}
                  key={window}
                >
                  {percent(summary[key][window])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PositionDialog({
  list,
  symbol,
  quote,
  close,
  save,
}: {
  list: List;
  symbol: string;
  quote?: Quote;
  close: () => void;
  save: Save;
}) {
  const current = list.positions?.[symbol];
  const [side, setSide] = useState<WatchPosition["side"] | "none">(
    current?.side ?? "long",
  );
  const [since, setSince] = useState(current?.since ?? today());
  const [price, setPrice] = useState(
    String(current?.price ?? quote?.price ?? ""),
  );
  const [note, setNote] = useState(
    current ? "" : quote ? "Last quote" : "No quote; enter a price",
  );

  async function pickDate(date: string) {
    setSince(date);
    if (!date) return;
    if (date >= today()) {
      setPrice(String(quote?.price ?? ""));
      setNote("Last quote");
      return;
    }
    setNote("Loading close");
    const age = (Date.now() - Date.parse(date)) / (365.25 * 86_400_000);
    const found = await api<Histories>(
      historyUrl([symbol], Math.min(30, age + 0.1)),
    )
      .then((result) => closeOn(result.series[0]?.points ?? [], date))
      .catch(() => null);
    setPrice(found == null ? "" : String(Math.round(found * 1e4) / 1e4));
    setNote(found == null ? "No close for that date" : "Close on that date");
  }

  return (
    <FormDialog
      title={`${symbol} position`}
      description="Track this symbol as a paper long or short from an entry date and price."
      close={close}
      submit={async (fields) => {
        const position =
          side === "none"
            ? null
            : {
                side,
                since: value(fields, "since"),
                price: Number(value(fields, "price")),
              };
        await save((workspace) => ({
          ...workspace,
          watchlists: workspace.watchlists.map((item) =>
            item.id === list.id
              ? setWatchPosition(item, symbol, position)
              : item,
          ),
        }));
      }}
    >
      <div className="fields-grid">
        <Field label="Position">
          <select
            value={side}
            onChange={(event) => {
              const next = event.target.value;
              setSide(next === "long" || next === "short" ? next : "none");
            }}
          >
            <option value="long">Long</option>
            <option value="short">Short</option>
            <option value="none">None</option>
          </select>
        </Field>
        {side === "none" ? null : (
          <>
            <Field label="Entry date">
              <Input
                name="since"
                type="date"
                required
                max={today()}
                value={since}
                onChange={(event) => void pickDate(event.target.value)}
              />
            </Field>
            <Field
              label={`Entry price${quote ? ` · ${quote.currency}` : ""}${note ? ` · ${note}` : ""}`}
            >
              <Input
                name="price"
                type="number"
                min=".00000001"
                step="any"
                required
                value={price}
                onChange={(event) => {
                  setPrice(event.target.value);
                  setNote("");
                }}
              />
            </Field>
          </>
        )}
      </div>
    </FormDialog>
  );
}
