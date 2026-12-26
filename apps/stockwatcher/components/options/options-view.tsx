"use client";

import { useEffect, useState } from "react";
import { Segment } from "@/components/alt/market";
import { Loading } from "@/components/shared";
import { DEFAULT_RATE, ivRank } from "@/lib/greeks";
import { type Leg, legFrom } from "@/lib/option-strategy";
import type {
  OptionContract,
  OptionsChainResponse,
  OptionsSurface,
} from "@/lib/options-types";
import { amount } from "@/lib/utils";
import { ChainView, TermTable } from "./chain";
import { SmileChart, StrikeView, TermStructure } from "./charts";
import { ContractDetail } from "./contract-detail";
import { ExpiryPicker } from "./expiries";
import { MarketFlow, TickerFlows } from "./flow";
import {
  expiryLabel,
  fixed,
  HeaderSource,
  money,
  OptionsError,
  points,
  QuoteNote,
  Stat,
  useChain,
  useSurface,
  vol,
} from "./parts";
import { PositioningView } from "./positioning";
import { mergeLeg, StrategyView } from "./strategy";
import { DistributionChart, VolatilityHeatmap } from "./surface";
import { TradesView } from "./trades";
import { useTickerTrades } from "./trades-access";
import { ImpliedVolatilityView, useIvHistory } from "./volatility";

const tabs = [
  ["chain", "Chain"],
  ["positioning", "Positioning"],
  ["strategy", "Strategy"],
  ["volatility", "Volatility"],
  ["strikes", "Open interest"],
  ["flows", "Large flows"],
  ["trades", "Trades"],
] as const;
type Tab = (typeof tabs)[number][0];
const MAX_EXPIRIES = 6;

function Summary({
  data,
  surface,
  ticker,
}: {
  data: OptionsChainResponse;
  surface: OptionsSurface | undefined;
  ticker: string;
}) {
  const history = useIvHistory(ticker);
  const rank = ivRank(history.data?.data.points ?? []);
  const stats = data.chains[0]?.stats;
  if (!stats) return null;
  const premium = stats.callPremium + stats.putPremium;
  const everyPremium = surface?.terms.reduce(
    (sum, term) => sum + term.callPremium + term.putPremium,
    0,
  );
  return (
    <dl className="quant-stats opt-stats">
      <Stat
        label="ATM IV"
        value={vol(stats.atmIv)}
        sub={`${stats.daysToExpiry}d`}
      />
      <Stat
        label="30-day IV"
        value={vol(surface?.iv30)}
        hint="At-the-money volatility interpolated to 30 days"
      />
      <Stat
        label="IV rank"
        value={rank?.rank == null ? "—" : rank.rank.toFixed(0)}
        sub={rank ? `${rank.observations} days` : undefined}
        hint="Position of 30-day IV between the sample's low (0) and high (100)"
      />
      <Stat
        label="IV percentile"
        value={rank ? `${rank.percentile.toFixed(0)}%` : "—"}
        sub={rank ? `${rank.observations} days` : undefined}
      />
      <Stat
        label="Expected move"
        value={
          stats.impliedMovePercent == null
            ? "—"
            : `±${stats.impliedMovePercent.toFixed(1)}%`
        }
        sub={stats.straddle ? `±${amount(stats.straddle.mid)}` : undefined}
        hint={
          stats.straddle
            ? `Price of the ${amount(stats.straddle.strike)} straddle`
            : undefined
        }
      />
      <Stat
        label="25Δ skew"
        value={points(stats.riskReversal25)}
        hint="25-delta call IV less put IV; negative when puts cost more"
      />
      <Stat label="Put/call volume" value={fixed(stats.putCallVolume)} />
      <Stat label="Put/call OI" value={fixed(stats.putCallOpenInterest)} />
      <Stat
        label="Max pain"
        value={amount(stats.maxPain)}
        hint="Strike where open contracts would pay holders least at expiry"
      />
      <Stat
        label="Premium traded"
        value={money(premium, data.currency)}
        sub={
          premium > 0
            ? `${((stats.callPremium / premium) * 100).toFixed(0)}% calls`
            : undefined
        }
        hint="Volume × last price × 100"
      />
      <Stat label="All expiries" value={money(everyPremium, data.currency)} />
    </dl>
  );
}

export function OptionsPanel({ ticker }: { ticker: string }) {
  const [tab, setTab] = useState<Tab>("chain");
  const [several, setSeveral] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [detail, setDetail] = useState<OptionContract | null>(null);
  const [legs, setLegs] = useState<Leg[] | null>(null);
  const chain = useChain(ticker, picked);
  const surface = useSurface(ticker);
  const { data } = chain;
  const tradesAllowed = useTickerTrades();

  // The contract fills the window, so the browser's Back button closes it.
  useEffect(() => {
    const onPop = () => setDetail(null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const openDetail = (item: OptionContract) => {
    window.history.pushState(null, "", window.location.href);
    setDetail(item);
  };
  const closeDetail = () => {
    setDetail(null);
    window.history.back();
  };

  if (chain.error && !data)
    return (
      <OptionsError
        error={chain.error}
        ticker={ticker}
        retry={() => void chain.mutate()}
      />
    );
  if (!data) return <Loading message="Loading the option chain" />;
  const selected = picked.length
    ? picked
    : data.chains.map((item) => item.stats.expiry);
  const usesPicker = tab === "chain" || tab === "strikes" || tab === "strategy";
  const manyAllowed = tab !== "strategy";
  const first = data.chains[0];
  return (
    <div className="term-stack opt">
      <div className="term-toolbar">
        <Segment
          label="Options section"
          value={tab}
          onChange={setTab}
          options={
            tradesAllowed ? tabs : tabs.filter(([key]) => key !== "trades")
          }
        />
        {usesPicker && manyAllowed ? (
          <Segment
            label="Expiry selection"
            value={several ? "several" : "one"}
            onChange={(value) => {
              setSeveral(value === "several");
              if (value === "one") setPicked(selected.slice(0, 1));
            }}
            options={[
              ["one", "One expiry"],
              ["several", `Up to ${MAX_EXPIRIES}`],
            ]}
          />
        ) : null}
      </div>
      {usesPicker ? (
        <ExpiryPicker
          expiries={data.expiries}
          terms={surface.data?.terms}
          selected={manyAllowed ? selected : selected.slice(0, 1)}
          onChange={(next) => {
            setPicked(next);
            // A strategy left as built follows the expiry; edited legs stay.
            if (tab === "strategy") setLegs(null);
          }}
          max={several && manyAllowed ? MAX_EXPIRIES : 1}
        />
      ) : null}
      {chain.error ? (
        <OptionsError
          error={chain.error}
          ticker={ticker}
          retry={() => void chain.mutate()}
        />
      ) : null}
      {tab === "positioning" ||
      tab === "strategy" ||
      tab === "trades" ? null : data.chains.length > 1 && usesPicker ? (
        <TermTable
          terms={data.chains.map((item) => item.stats)}
          currency={data.currency}
        />
      ) : (
        <>
          <Summary data={data} surface={surface.data} ticker={ticker} />
          {first && !usesPicker ? (
            <p className="term-source">
              Figures above are for {expiryLabel(first.stats.expiry)} unless
              named otherwise.
            </p>
          ) : null}
        </>
      )}
      {tab === "trades" ? null : <QuoteNote header={data} />}
      {tab === "trades" ? (
        <TradesView symbol={ticker} />
      ) : tab === "chain" ? (
        <ChainView data={data} pending={chain.isValidating} open={openDetail} />
      ) : tab === "strategy" ? (
        <StrategyView
          data={data}
          terms={surface.data?.terms}
          legs={legs}
          setLegs={setLegs}
        />
      ) : surface.error && !surface.data ? (
        <OptionsError
          error={surface.error}
          ticker={ticker}
          retry={() => void surface.mutate()}
        />
      ) : !surface.data ? (
        <Loading message="Loading every expiry" />
      ) : (
        <>
          {tab === "positioning" ? (
            <PositioningView surface={surface.data} open={openDetail} />
          ) : null}
          {tab === "flows" ? <TickerFlows surface={surface.data} /> : null}
          {tab === "strikes" ? (
            <StrikeView surface={surface.data} chains={data.chains} />
          ) : null}
          {tab === "volatility" ? (
            <>
              <VolatilityHeatmap surface={surface.data} />
              <DistributionChart surface={surface.data} />
              <div className="quant-split opt-split-charts">
                <TermStructure surface={surface.data} />
                <SmileChart surface={surface.data} />
              </div>
              <TermTable
                terms={surface.data.terms}
                currency={surface.data.currency}
                active={first?.stats.expiry}
                choose={(expiry) => {
                  setSeveral(false);
                  setPicked([expiry]);
                  setTab("chain");
                }}
              />
            </>
          ) : null}
          <HeaderSource header={surface.data} />
        </>
      )}
      {detail ? (
        <ContractDetail
          contract={detail}
          siblings={
            data.chains.find((item) => item.stats.expiry === detail.expiry)
              ?.contracts ?? []
          }
          header={data}
          rate={first?.stats.rate ?? DEFAULT_RATE}
          select={setDetail}
          close={closeDetail}
          add={(item, quantity) => {
            const leg = legFrom(item, quantity);
            if (leg) setLegs((current) => mergeLeg(current ?? [], leg));
            closeDetail();
            setTab("strategy");
          }}
        />
      ) : null}
    </div>
  );
}

export function ImpliedVolatility({ ticker }: { ticker: string }) {
  return <ImpliedVolatilityView ticker={ticker} />;
}

export function OptionsFlowBoard({
  select,
}: {
  select: (symbol: string) => void;
}) {
  return <MarketFlow select={select} />;
}
