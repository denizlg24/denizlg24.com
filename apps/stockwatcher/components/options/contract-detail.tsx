"use client";

import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";
import useSWR from "swr";
import { Segment } from "@/components/alt/market";
import {
  QUOTES_MS,
  StateBadge,
  sizeText,
  useIbkrFeed,
} from "@/components/ibkr/shared";
import { api, Empty, Failure, Loading, Tick } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { isQuoted, withLiveQuote } from "@/lib/ibkr";
import type { IbkrQuotes } from "@/lib/ibkr-types";
import { contractPrice } from "@/lib/option-strategy";
import { probabilityAbove, yearsToExpiry } from "@/lib/options-analytics";
import type {
  ContractHistory,
  OptionContract,
  OptionsHeader,
} from "@/lib/options-types";
import { amount, tone } from "@/lib/utils";
import { ContractChart } from "./contract-chart";
import {
  CopySymbol,
  count,
  expiryLabel,
  fixed,
  money,
  points,
  Stat,
  sourceNotes,
  stamp,
  vol,
} from "./parts";
import { FlowStrip, TradesView } from "./trades";
import { useIbkr, useTradesAccess } from "./trades-access";

/** One contract in the whole window: its figures over its history. */
export function ContractDetail({
  contract: listed,
  siblings,
  header,
  rate,
  select,
  close,
  add,
}: {
  contract: OptionContract;
  /** Loaded contracts of the same expiry, to step through. */
  siblings: OptionContract[];
  header: OptionsHeader;
  rate: number;
  select: (item: OptionContract) => void;
  close: () => void;
  /** Adds the contract to the strategy: 1 bought, -1 sold. */
  add: (item: OptionContract, quantity: number) => void;
}) {
  const tradesAllowed = useTradesAccess();
  const ibkr = useIbkr();
  const feed = useIbkrFeed<IbkrQuotes>(
    "quotes",
    ibkr ? { keys: `OPT:${header.symbol}:${listed.contract}` } : null,
    QUOTES_MS,
  );
  const quote = feed.data?.data.quotes[0];
  const live = !feed.broken && quote && isQuoted(quote) ? quote : null;
  const item = live ? withLiveQuote(listed, live) : listed;
  const greeks = live?.greeks?.delta != null ? live.greeks : listed.greeks;
  const spot = live?.greeks?.underlying ?? header.spot;
  /** Marks a figure that IBKR has not sent, among ones that it has. */
  const delayed = (sent: number | null | undefined) =>
    live && sent == null ? "delayed" : undefined;
  const [view, setView] = useState<"history" | "flow">("history");
  const query = new URLSearchParams({
    symbol: header.symbol,
    contract: item.contract,
  });
  const history = useSWR<ContractHistory>(
    `/api/options/history?${query}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 1 },
  );
  const days = history.data?.points ?? [];
  const price = contractPrice(item);
  const breakeven =
    price == null
      ? null
      : item.side === "call"
        ? item.strike + price
        : item.strike - price;
  const above =
    breakeven == null || item.iv == null
      ? null
      : probabilityAbove(
          breakeven,
          item.iv,
          yearsToExpiry(item.expiry, live?.at ?? Date.parse(header.spotTime)),
          {
            spot,
            rate,
            dividendYield: header.dividendYield ?? 0,
          },
        );
  const pays = above == null ? null : item.side === "call" ? above : 1 - above;
  const readings = days.flatMap((day) => (day.iv == null ? [] : [day.iv]));
  const spread =
    item.bid != null && item.ask != null && item.mid
      ? ((item.ask - item.bid) / item.mid) * 100
      : null;
  const side = siblings
    .filter((other) => other.side === item.side)
    .toSorted((a, b) => a.strike - b.strike);
  const at = side.findIndex((other) => other.contract === item.contract);
  const below = at < 0 ? undefined : side[at - 1];
  const higher = at < 0 ? undefined : side[at + 1];
  const opposite = siblings.find(
    (other) => other.side !== item.side && other.strike === item.strike,
  );
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Content className="oc" aria-describedby={undefined}>
          <header className="oc-head">
            <Dialog.Title>
              {header.symbol} {expiryLabel(item.expiry)} {amount(item.strike)}{" "}
              {item.side}
            </Dialog.Title>
            <CopySymbol contract={item.contract} />
            {live ? <StateBadge state="live" /> : null}
            <div className="oc-group">
              <div className="seg" role="group" aria-label="Strike">
                <button
                  type="button"
                  aria-label="Lower strike"
                  title={below ? `${amount(below.strike)} strike` : undefined}
                  disabled={!below}
                  onClick={() => below && select(below)}
                >
                  <ChevronLeft aria-hidden size={13} />
                </button>
                <button
                  type="button"
                  aria-label="Higher strike"
                  title={higher ? `${amount(higher.strike)} strike` : undefined}
                  disabled={!higher}
                  onClick={() => higher && select(higher)}
                >
                  <ChevronRight aria-hidden size={13} />
                </button>
              </div>
              {opposite ? (
                <Segment
                  label="Side"
                  value={item.side}
                  onChange={(next) => next !== item.side && select(opposite)}
                  options={[
                    ["call", "Call"],
                    ["put", "Put"],
                  ]}
                />
              ) : null}
            </div>
            {tradesAllowed ? (
              <Segment
                label="View"
                value={view}
                onChange={setView}
                options={[
                  ["history", "History"],
                  ["flow", "Flow"],
                ]}
              />
            ) : null}
            <div className="oc-actions">
              <Button
                size="sm"
                disabled={price == null}
                onClick={() => add(item, 1)}
              >
                Buy in a strategy
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={price == null}
                onClick={() => add(item, -1)}
              >
                Sell in a strategy
              </Button>
              <Dialog.Close
                className="oc-close"
                aria-label="Close"
                title="Close (Esc)"
              >
                <X aria-hidden size={16} />
              </Dialog.Close>
            </div>
          </header>
          <dl className="quant-stats opt-stats">
            {live ? (
              <>
                <Stat
                  label="Bid"
                  value={<Tick key={item.contract} value={item.bid} />}
                  sub={`× ${sizeText(live.bidSize)}`}
                />
                <Stat
                  label="Ask"
                  value={<Tick key={item.contract} value={item.ask} />}
                  sub={`× ${sizeText(live.askSize)}`}
                  hint={
                    spread == null ? undefined : `${spread.toFixed(1)}% wide`
                  }
                />
              </>
            ) : (
              <Stat
                label="Bid / ask"
                value={`${amount(item.bid)} / ${amount(item.ask)}`}
                sub={spread == null ? undefined : `${spread.toFixed(1)}% wide`}
              />
            )}
            <Stat
              label="Last"
              value={
                live ? (
                  <Tick key={item.contract} value={item.last} />
                ) : (
                  amount(item.last)
                )
              }
              sub={
                item.changePercent == null ? undefined : (
                  <span className={tone(item.changePercent)}>
                    {item.changePercent > 0 ? "+" : ""}
                    {item.changePercent.toFixed(1)}%
                  </span>
                )
              }
              hint={
                live?.last != null
                  ? undefined
                  : `Traded ${stamp(item.lastTrade)}`
              }
            />
            <Stat
              label="Implied volatility"
              value={
                live ? (
                  <Tick key={item.contract} value={item.iv} format={vol} />
                ) : (
                  vol(item.iv)
                )
              }
              sub={item.ivChange == null ? undefined : points(item.ivChange)}
              hint={item.ivSource ? sourceNotes[item.ivSource] : undefined}
            />
            <Stat
              label="Breakeven"
              value={amount(breakeven)}
              sub={
                breakeven == null
                  ? undefined
                  : `${breakeven > spot ? "+" : ""}${((breakeven / spot - 1) * 100).toFixed(1)}%`
              }
            />
            <Stat
              label="Buyer profits"
              value={pays == null ? "—" : `${(pays * 100).toFixed(0)}%`}
              hint="Chance of finishing past the breakeven, if returns are lognormal at this volatility"
            />
            <Stat
              label="Delta"
              value={fixed(greeks?.delta)}
              sub={delayed(live?.greeks?.delta)}
            />
            <Stat label="Gamma" value={fixed(greeks?.gamma, 4)} />
            <Stat
              label="Theta"
              value={fixed(greeks?.theta, 3)}
              hint="Per calendar day"
            />
            <Stat
              label="Vega"
              value={fixed(greeks?.vega, 3)}
              hint="Per volatility point"
            />
            <Stat label="Volume" value={count(item.volume)} />
            <Stat
              label="Open interest"
              value={count(item.openInterest)}
              sub={
                item.openInterestChange == null
                  ? undefined
                  : `${item.openInterestChange > 0 ? "+" : ""}${count(item.openInterestChange)}`
              }
            />
            <Stat
              label="Premium traded"
              value={money(item.premium, header.currency)}
            />
          </dl>
          {tradesAllowed && view === "history" ? (
            <FlowStrip
              symbol={header.symbol}
              contract={item}
              open={() => setView("flow")}
            />
          ) : null}
          {view === "flow" ? (
            <TradesView
              key={item.contract}
              symbol={header.symbol}
              contract={item}
            />
          ) : history.error ? (
            <Failure
              error={history.error}
              retry={() => void history.mutate()}
            />
          ) : !history.data ? (
            <Loading message="Loading the contract's history" />
          ) : days.length < 2 ? (
            <Empty title="This contract has hardly traded" />
          ) : (
            <ContractChart
              key={item.contract}
              days={days}
              contract={item.contract}
              currency={header.currency}
            />
          )}
          {view === "history" && days.length > 1 ? (
            <p className="term-source">
              Daily last trades from Yahoo Finance. Volatility is solved from
              each against that day&apos;s close, and left out on days the
              contract did not trade
              {readings.length
                ? `; it ranged from ${vol(Math.min(...readings))} to ${vol(Math.max(...readings))}`
                : ""}
              .
            </p>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
