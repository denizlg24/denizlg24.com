"use client";

import { ArrowDownToLine, Plus, Save, X } from "lucide-react";
import Papa from "papaparse";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  concentration,
  type Holding,
  holdingsAfter,
  rebalance,
  weighted,
} from "@/lib/portfolio-analytics";
import { symbolPattern } from "@/lib/universes";
import { amount, compact, number, tone } from "@/lib/utils";
import { useQuotes } from "../market-widgets";
import { SymbolLink, signed } from "../shared";
import { useProfiles } from "./overview";

export type OrderTicket = {
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const pct = (value: number | null | undefined, digits = 1) =>
  value == null ? "—" : `${value.toFixed(digits)}%`;

function parseTargets(draft: Record<string, string>) {
  const targets: Record<string, number> = {};
  for (const [symbol, text] of Object.entries(draft)) {
    if (!text.trim()) continue;
    const value = Number(text);
    if (Number.isFinite(value) && value >= 0 && value <= 100)
      targets[symbol] = value;
  }
  return targets;
}

/** Key order is not preserved by the database, so compare entries. */
function sameTargets(a: Record<string, number>, b: Record<string, number>) {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Math.abs((b[key] ?? Number.NaN) - a[key]) < 1e-9)
  );
}

const asDraft = (targets: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(targets).map(([symbol, value]) => [symbol, String(value)]),
  );

function Impact({
  label,
  before,
  after,
  format,
}: {
  label: string;
  before: number | null;
  after: number | null;
  format: (value: number | null) => string;
}) {
  const moved =
    before != null && after != null && Math.abs(after - before) > 1e-6;
  return (
    <div className="book-impact">
      <dt>{label}</dt>
      <dd>
        <span className="muted">{format(before)}</span>
        <span aria-hidden>→</span>
        <strong className={moved ? "book-moved" : undefined}>
          {format(after)}
        </strong>
      </dd>
    </div>
  );
}

export function Rebalance({
  holdings: positions,
  currency,
  saved,
  brokerCash,
  saveTargets,
  drift,
  saveDrift,
  record,
  select,
}: {
  holdings: Holding[];
  currency: string;
  saved: Record<string, number>;
  brokerCash: number | null;
  saveTargets: (targets: Record<string, number>) => Promise<void>;
  drift: {
    threshold: number;
    enabled: boolean;
    lastMessage: string | null;
  } | null;
  saveDrift: (threshold: number | null) => Promise<void>;
  record?: (orders: OrderTicket[]) => Promise<void>;
  select: (symbol: string) => void;
}) {
  // Targets are long weights: shorts are left as they are, and named below.
  const holdings = positions.filter((item) => item.quantity > 0);
  const shorts = positions
    .filter((item) => item.quantity < 0)
    .map((item) => item.symbol);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    asDraft(saved),
  );
  const [cash, setCash] = useState("");
  const [whole, setWhole] = useState(true);
  const [band, setBandTrade] = useState("0.25");
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState<"save" | "record" | "drift" | null>(null);
  const [driftBand, setDriftBand] = useState(String(drift?.threshold ?? 5));
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();

  const held = new Set(holdings.map((item) => item.symbol));
  const extra = Object.keys(draft).filter(
    (symbol) => !held.has(symbol) && !shorts.includes(symbol),
  );
  const { data: quoteData } = useQuotes(extra);
  const prices = useMemo(
    () =>
      new Map(
        (quoteData?.quotes ?? [])
          .filter((quote) => quote.currency === currency)
          .map((quote) => [quote.symbol, quote.price]),
      ),
    [quoteData, currency],
  );
  const foreign = (quoteData?.quotes ?? [])
    .filter((quote) => quote.currency !== currency)
    .map((quote) => quote.symbol);
  const { profiles } = useProfiles([...held, ...extra]);

  const targets = parseTargets(draft);
  const cashDelta = Number(cash) || 0;
  const plan = rebalance(
    positions,
    targets,
    prices,
    cashDelta,
    whole,
    Math.max(0, Number(band) || 0),
  );
  const orders = plan.orders.filter((order) => Math.abs(order.delta) > 1e-9);
  const after = holdingsAfter(plan);
  const dirty = !sameTargets(targets, saved);
  const beta = (book: Holding[]) =>
    weighted(book, (symbol) => profiles.get(symbol)?.beta).value;
  const yieldOf = (book: Holding[]) => {
    const value = weighted(
      book,
      (symbol) => profiles.get(symbol)?.dividendYield,
    ).value;
    return value == null ? null : value * 100;
  };
  const before = concentration(holdings);
  const afterShape = concentration(after);
  const rows = [...plan.orders].sort(
    (a, b) =>
      b.currentWeight - a.currentWeight || a.symbol.localeCompare(b.symbol),
  );

  function setAll(next: Record<string, number>) {
    setDraft(asDraft(next));
    setConfirming(false);
  }
  function addSymbol() {
    const symbol = adding.trim().toUpperCase();
    if (!symbolPattern.test(symbol)) return;
    setDraft((current) => ({ ...current, [symbol]: current[symbol] ?? "0" }));
    setAdding("");
  }
  async function saveAll() {
    setBusy("save");
    try {
      await saveTargets(targets);
      setMessage({ text: "Targets saved.", error: false });
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  }
  async function recordAll() {
    if (!record) return;
    if (!confirming) return setConfirming(true);
    setBusy("record");
    try {
      await record(
        orders.map((order) => ({
          symbol: order.symbol,
          side: order.delta > 0 ? "buy" : "sell",
          quantity: Math.abs(order.delta),
          price: order.price,
        })),
      );
      setMessage({
        text: `${orders.length} trades recorded at last prices.`,
        error: false,
      });
      setConfirming(false);
      // The recorded trades consumed the contribution; keeping it would
      // plan the same cash a second time.
      setCash("");
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  }
  async function toggleDrift(on: boolean) {
    const threshold = Number(driftBand);
    if (on && !(threshold > 0 && threshold <= 50)) {
      setMessage({
        text: "Choose a drift band between 0 and 50 points.",
        error: true,
      });
      return;
    }
    setBusy("drift");
    try {
      await saveDrift(on ? threshold : null);
      setMessage({
        text: on
          ? `Daily drift alert set at ±${threshold}pp. It reads your saved targets each evening after the US close.`
          : "Drift alert removed.",
        error: false,
      });
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  }
  function exportOrders() {
    const csv = Papa.unparse(
      orders.map((order) => ({
        symbol: order.symbol,
        side: order.delta > 0 ? "BUY" : "SELL",
        quantity: Math.abs(order.delta),
        limit: order.price,
        notional: Math.abs(order.value).toFixed(2),
        currency,
        current_weight: order.currentWeight.toFixed(2),
        target_weight: order.targetWeight?.toFixed(2) ?? "",
      })),
      { escapeFormulae: true },
    );
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "stockwatcher-orders.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  const sumTone =
    Math.abs(plan.targetSum - 100) < 0.05
      ? "positive"
      : plan.targetSum > 100
        ? "negative"
        : "neutral";

  return (
    <div className="book-rebalance">
      {shorts.length ? (
        <p className="book-none">
          Short positions are left out of targets and orders:{" "}
          {shorts.join(", ")}. Weights below are of the long book.
        </p>
      ) : null}
      <div className="book-rebalance-bar">
        <div className="row-actions">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setAll(
                Object.fromEntries(
                  holdings.map((item) => [
                    item.symbol,
                    round1((item.marketValue / (plan.nav || 1)) * 100),
                  ]),
                ),
              )
            }
          >
            Start from current
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const names = [...new Set([...held, ...extra])];
              setAll(
                Object.fromEntries(
                  names.map((symbol) => [
                    symbol,
                    Math.floor(1000 / names.length) / 10,
                  ]),
                ),
              );
            }}
          >
            Equal weight
          </Button>
          {plan.targetSum > 0 && Math.abs(plan.targetSum - 100) >= 0.05 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setAll(
                  Object.fromEntries(
                    Object.entries(targets).map(([symbol, value]) => [
                      symbol,
                      Math.round((value / plan.targetSum) * 10_000) / 100,
                    ]),
                  ),
                )
              }
            >
              Scale to 100%
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setAll({})}>
            Clear
          </Button>
        </div>
        <form
          className="book-add"
          onSubmit={(event) => {
            event.preventDefault();
            addSymbol();
          }}
        >
          <Input
            aria-label="Add a symbol to the model"
            placeholder="Add symbol"
            value={adding}
            maxLength={24}
            onChange={(event) => setAdding(event.target.value.toUpperCase())}
          />
          <Button type="submit" variant="ghost" size="icon-sm" aria-label="Add">
            <Plus />
          </Button>
        </form>
        <label className="book-cash">
          <span>Cash {cashDelta < 0 ? "out" : "in"}</span>
          <Input
            inputMode="decimal"
            placeholder="0"
            value={cash}
            onChange={(event) => setCash(event.target.value)}
          />
          {brokerCash ? (
            <button
              type="button"
              className="figure-link"
              onClick={() => setCash(String(Math.floor(brokerCash)))}
            >
              Use {compact(brokerCash)} held
            </button>
          ) : null}
        </label>
        {plan.unfunded ? (
          <span className="negative book-unfunded" role="alert">
            Withdrawal exceeds the book&apos;s {compact(plan.nav)} {currency}
          </span>
        ) : null}
        <label className="book-cash">
          <span>Skip trades under</span>
          <Input
            className="book-min-trade"
            inputMode="decimal"
            aria-label="Skip trades smaller than this percent of the book"
            value={band}
            onChange={(event) => setBandTrade(event.target.value)}
          />
          <span>% of book</span>
        </label>
        <label className="book-toggle">
          <input
            type="checkbox"
            checked={whole}
            onChange={(event) => setWhole(event.target.checked)}
          />
          Whole shares
        </label>
      </div>

      <table className="data-table book-orders">
        <thead>
          <tr>
            <th>Symbol</th>
            <th className="num">Last</th>
            <th className="num">Shares</th>
            <th className="num">Current</th>
            <th className="num">Target %</th>
            <th>Drift</th>
            <th className="num">Order</th>
            <th className="num">Notional</th>
            <th className="num">After</th>
            <th aria-label="Remove" />
          </tr>
        </thead>
        <tbody>
          {rows.map((order) => {
            const drift =
              order.targetWeight == null
                ? null
                : order.currentWeight - order.targetWeight;
            return (
              <tr key={order.symbol}>
                <td>
                  <SymbolLink symbol={order.symbol} select={select} />
                  {held.has(order.symbol) ? null : (
                    <small className="book-new">new</small>
                  )}
                </td>
                <td className="num">{amount(order.price)}</td>
                <td className="num muted">{number(order.shares)}</td>
                <td className="num">{pct(order.currentWeight)}</td>
                <td className="num">
                  <input
                    className="book-target"
                    inputMode="decimal"
                    aria-label={`Target weight for ${order.symbol}`}
                    placeholder="hold"
                    value={draft[order.symbol] ?? ""}
                    onChange={(event) => {
                      setConfirming(false);
                      setDraft((current) => ({
                        ...current,
                        [order.symbol]: event.target.value,
                      }));
                    }}
                  />
                </td>
                <td>
                  {drift == null ? (
                    <span className="muted">—</span>
                  ) : (
                    <span className="book-drift">
                      <span className="book-track" aria-hidden>
                        <i
                          className={drift > 0 ? "over" : "under"}
                          style={{
                            width: `${Math.min(50, Math.abs(drift) * 5)}%`,
                            [drift >= 0 ? "left" : "right"]: "50%",
                          }}
                        />
                      </span>
                      <small
                        className={
                          Math.abs(drift) >= 2 ? "book-moved" : "muted"
                        }
                      >
                        {Math.abs(drift) < 0.05
                          ? "0.0"
                          : `${drift > 0 ? "+" : ""}${drift.toFixed(1)}`}
                        pp
                      </small>
                    </span>
                  )}
                </td>
                <td className="num">
                  {Math.abs(order.delta) > 1e-9 ? (
                    <span
                      className={`book-side ${order.delta > 0 ? "buy" : "sell"}`}
                    >
                      {order.delta > 0 ? "BUY" : "SELL"}{" "}
                      {number(Math.abs(order.delta))}
                    </span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className={`num ${tone(order.value)}`}>
                  {Math.abs(order.value) > 1e-6 ? signed(order.value) : "—"}
                </td>
                <td className="num">{pct(order.postWeight)}</td>
                <td>
                  {held.has(order.symbol) ? null : (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove ${order.symbol}`}
                      onClick={() =>
                        setDraft((current) => {
                          const next = { ...current };
                          delete next[order.symbol];
                          return next;
                        })
                      }
                    >
                      <X />
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {foreign.length ? (
        <p className="book-none">
          {foreign.join(", ")} trade in another currency and are left out of
          this {currency} plan.
        </p>
      ) : null}

      <div className="book-split">
        <dl className="book-metrics book-plan">
          <div className="book-metric">
            <dt>Targets</dt>
            <dd className={sumTone}>{pct(plan.targetSum)}</dd>
            <small>{Object.keys(targets).length} set · rest held</small>
          </div>
          <div className="book-metric">
            <dt>Buys</dt>
            <dd>{compact(plan.buys)}</dd>
            <small>
              {orders.filter((order) => order.delta > 0).length} orders
            </small>
          </div>
          <div className="book-metric">
            <dt>Sells</dt>
            <dd>{compact(plan.sells)}</dd>
            <small>
              {orders.filter((order) => order.delta < 0).length} orders
            </small>
          </div>
          <div className="book-metric">
            <dt>Turnover</dt>
            <dd>{pct(plan.turnover)}</dd>
            <small>
              of {compact(plan.nav)} {currency}
            </small>
          </div>
          <div className="book-metric">
            <dt>Cash after</dt>
            <dd className={plan.cashLeft < -0.005 ? "negative" : undefined}>
              {compact(plan.cashLeft)}
            </dd>
            <small>
              {pct(plan.postNav ? (plan.cashLeft / plan.postNav) * 100 : null)}
            </small>
          </div>
        </dl>
        <dl className="book-impacts">
          <Impact
            label="Beta"
            before={beta(holdings)}
            after={beta(after)}
            format={(value) => (value == null ? "—" : value.toFixed(2))}
          />
          <Impact
            label="Effective positions"
            before={before.effective || null}
            after={afterShape.effective || null}
            format={(value) => (value == null ? "—" : value.toFixed(1))}
          />
          <Impact
            label="Top 5"
            before={before.top5}
            after={afterShape.top5}
            format={(value) => pct(value)}
          />
          <Impact
            label="Dividend yield"
            before={yieldOf(holdings)}
            after={yieldOf(after)}
            format={(value) => pct(value, 2)}
          />
        </dl>
      </div>

      <div className="book-drift-alert">
        <label>
          <span>Alert me when a position drifts</span>
          <span className="book-band">
            ±
            <input
              inputMode="decimal"
              aria-label="Drift band in percentage points"
              value={driftBand}
              onChange={(event) => setDriftBand(event.target.value)}
            />
            pp
          </span>
          <span className="muted">from its saved target · checked daily</span>
        </label>
        {drift ? (
          <>
            <span className="book-drift-state">
              {drift.enabled ? "On" : "Paused"}
              {drift.lastMessage ? ` · last: ${drift.lastMessage}` : ""}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null || Number(driftBand) === drift.threshold}
              onClick={() => void toggleDrift(true)}
            >
              Update
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              onClick={() => void toggleDrift(false)}
            >
              Remove
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={busy !== null || Object.keys(saved).length === 0}
            title={
              Object.keys(saved).length === 0
                ? "Save target weights first"
                : undefined
            }
            onClick={() => void toggleDrift(true)}
          >
            Set drift alert
          </Button>
        )}
      </div>
      <div className="book-rebalance-actions">
        {message ? (
          <span className={message.error ? "negative" : "muted"} role="status">
            {message.text}
          </span>
        ) : (
          <span className="muted">
            {dirty ? "Unsaved target changes" : "Targets match the saved model"}
          </span>
        )}
        <div className="row-actions">
          <Button
            variant="ghost"
            size="sm"
            onClick={exportOrders}
            disabled={!orders.length || plan.unfunded}
          >
            <ArrowDownToLine /> Orders CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={saveAll}
            disabled={!dirty || busy !== null}
          >
            <Save /> Save targets
          </Button>
          {record ? (
            <Button
              size="sm"
              variant={confirming ? "destructive" : "default"}
              onClick={recordAll}
              disabled={!orders.length || busy !== null || plan.unfunded}
            >
              {confirming
                ? `Confirm ${orders.length} trades`
                : `Record ${orders.length} trades`}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
