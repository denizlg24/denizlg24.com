"use client";

import { RefreshCw, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import useSWR, { useSWRConfig } from "swr";
import { markdownComponents } from "@/components/assistant/markdown";
import { api, Change, Failure } from "@/components/shared";
import { Button } from "@/components/ui/button";
import type { DashboardState } from "@/lib/assistant-types";
import { unitFactor } from "@/lib/fx-rates";
import type { Brief } from "@/lib/memory-types";
import type { Workspace } from "@/lib/models";
import { positionsFor } from "@/lib/portfolio";
import {
  activeWeights,
  type BenchmarkSectors,
  catalysts,
  exposures,
  type Holding,
} from "@/lib/portfolio-analytics";
import { amount, today } from "@/lib/utils";
import { useProfiles } from "../book/overview";
import { useHoldings } from "./data";
import {
  DeskEmpty,
  SkeletonRows,
  Stamp,
  SymbolButton,
  useLocalDate,
  useNow,
  WidgetFrame,
  type WidgetProps,
} from "./frame";

const autoKey = "stockwatcher:brief-auto";
const claimed = new Set<string>();

function claimAutoBrief(date: string) {
  if (claimed.has(date)) return false;
  claimed.add(date);
  try {
    if (localStorage.getItem(autoKey) === date) return false;
    localStorage.setItem(autoKey, date);
  } catch {}
  return true;
}

type Stream = {
  date: string;
  text: string;
  status: "streaming" | "failed";
  error?: Error;
};

export function BriefWidget({ ctx }: WidgetProps<"brief">) {
  return ctx.aiEnabled ? <AiBrief {...ctx} /> : <MorningSummary {...ctx} />;
}

function AiBrief({ onOpenView, manualBrief }: WidgetProps<"brief">["ctx"]) {
  const date = useLocalDate();
  const key = date ? `/api/brief?date=${date}` : null;
  const { mutate: store } = useSWRConfig();
  const [stream, setStream] = useState<Stream | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const generate = useCallback(
    async (day: string) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      setStream({ date: day, text: "", status: "streaming" });
      let text = "";
      try {
        const response = await fetch("/api/brief", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ date: day }),
          signal: current.signal,
        });
        if (!response.ok || !response.body) {
          const body: { error?: string } | null = await response
            .json()
            .catch(() => null);
          throw new Error(body?.error ?? "The brief could not be generated.");
        }
        const reader = response.body
          .pipeThrough(new TextDecoderStream())
          .getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += value;
          setStream({ date: day, text, status: "streaming" });
        }
        const content = text.trim();
        if (!content) throw new Error("The model returned an empty brief.");
        await store<Brief | null>(
          `/api/brief?date=${day}`,
          { date: day, content, generatedAt: new Date().toISOString() },
          { revalidate: false },
        );
        setStream(null);
      } catch (cause) {
        if (current.signal.aborted) return;
        setStream({
          date: day,
          text,
          status: "failed",
          error:
            cause instanceof Error
              ? cause
              : new Error("The brief could not be generated."),
        });
      }
    },
    [store],
  );

  const { data, error, isLoading, mutate } = useSWR<Brief | null>(key, api, {
    revalidateOnFocus: false,
    errorRetryCount: 1,
    onSuccess: (brief) => {
      if (
        !manualBrief &&
        brief === null &&
        date &&
        !stream &&
        claimAutoBrief(date)
      )
        void generate(date);
    },
  });

  const streaming = stream?.status === "streaming";
  const content = stream?.text || data?.content || "";
  return (
    <WidgetFrame
      label="Morning brief"
      className="desk-brief"
      subtitle={date ? `For ${date} · your book, movers and news` : undefined}
      ask="Walk me through today's brief: what matters most for my book, and what should I watch into the close?"
      actions={
        <Button
          variant="ghost"
          size="xs"
          disabled={!date || streaming}
          onClick={() => date && void generate(date)}
        >
          <RefreshCw className={streaming ? "animate-spin" : undefined} />
          {data || stream ? "Regenerate" : "Generate"}
        </Button>
      }
      foot={
        <>
          <span>
            {streaming
              ? "Writing from live portfolio, watchlist, news and alert data…"
              : "AI-written from your ledger, watchlists, news and alerts · verify before acting"}
          </span>
          {data?.generatedAt && !streaming ? (
            <Stamp ms={Date.parse(data.generatedAt)} prefix="Generated" />
          ) : null}
        </>
      }
    >
      <Failure error={error} retry={mutate} />
      {stream?.status === "failed" ? (
        <Failure error={stream.error} retry={() => date && generate(date)} />
      ) : null}
      {content ? (
        <div className="desk-brief-body" aria-busy={streaming}>
          <Streamdown
            mode={streaming ? "streaming" : "static"}
            isAnimating={streaming}
            components={markdownComponents}
          >
            {content}
          </Streamdown>
        </div>
      ) : isLoading || !date || streaming ? (
        <SkeletonRows rows={6} label="Loading the morning brief" />
      ) : !error && stream?.status !== "failed" ? (
        <DeskEmpty
          title="No brief yet today"
          action={
            <Button size="sm" onClick={() => date && void generate(date)}>
              <Sparkles /> Generate today&rsquo;s brief
            </Button>
          }
        >
          It reads your positions, watchlists, alerts and holdings news.{" "}
          <button
            type="button"
            className="desk-link"
            onClick={() => onOpenView({ view: "portfolio" })}
          >
            Check your ledger
          </button>{" "}
          first if positions are missing.
        </DeskEmpty>
      ) : null}
    </WidgetFrame>
  );
}

function MorningSummary({
  workspace,
  refresh,
  onOpenSymbol,
  onOpenView,
}: WidgetProps<"brief">["ctx"]) {
  const date = useLocalDate();
  const { rows, totals, loading, quotes } = useHoldings(workspace, refresh);
  const ranked = rows
    .filter((row) => row.quote?.percent != null)
    .toSorted((a, b) => (b.quote?.percent ?? 0) - (a.quote?.percent ?? 0));
  const gainers = ranked.filter((row) => (row.quote?.percent ?? 0) > 0);
  const losers = ranked
    .filter((row) => (row.quote?.percent ?? 0) < 0)
    .toReversed();
  const now = useNow();
  const dayAgo = now ? now - 86_400_000 : Infinity;
  const triggered = workspace.alerts.filter(
    (alert) => alert.lastTriggered && Date.parse(alert.lastTriggered) >= dayAgo,
  );
  return (
    <WidgetFrame
      label="Morning summary"
      className="desk-brief"
      subtitle={date ? `${date} · computed from your ledger` : undefined}
      ask="Summarise my book this morning: biggest movers, triggered alerts and what to watch."
      foot={
        <>
          <span>
            {quotes.data?.source ?? "Market data"} · AI brief is unavailable
          </span>
          <span>Totals per currency, never converted</span>
        </>
      }
    >
      {loading ? (
        <SkeletonRows rows={5} label="Loading the morning summary" />
      ) : rows.length === 0 ? (
        <DeskEmpty
          title="No open positions"
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => onOpenView({ view: "portfolio" })}
            >
              Record a transaction
            </Button>
          }
        >
          Add your trades to see overnight moves in your book here.
        </DeskEmpty>
      ) : (
        <div className="desk-summary">
          <div className="stat-row">
            {totals.map((total) => (
              <div className="figure" key={total.currency}>
                <span className="figure-label">Day · {total.currency}</span>
                <strong
                  className={`figure-value ${total.day > 0 ? "positive" : total.day < 0 ? "negative" : ""}`}
                >
                  {total.day > 0 ? "+" : ""}
                  {amount(total.day)}
                </strong>
                <span className="figure-sub">
                  on {amount(total.value)} {total.currency}
                </span>
              </div>
            ))}
            <div className="figure">
              <span className="figure-label">Alerts · 24h</span>
              <strong className="figure-value">{triggered.length}</strong>
              <span className="figure-sub">triggered</span>
            </div>
          </div>
          <div className="desk-split">
            <MoverList
              title="Leading"
              rows={gainers.slice(0, 3)}
              onOpenSymbol={onOpenSymbol}
            />
            <MoverList
              title="Lagging"
              rows={losers.slice(0, 3)}
              onOpenSymbol={onOpenSymbol}
            />
          </div>
          <Agenda
            workspace={workspace}
            rows={rows}
            onOpenSymbol={onOpenSymbol}
            onOpenView={onOpenView}
          />
          {triggered.length ? (
            <ul className="ruled-list flush-top">
              {triggered.map((alert) => (
                <li key={alert.id} className="desk-line">
                  <SymbolButton symbol={alert.symbol} onOpen={onOpenSymbol} />
                  <span className="muted">
                    crossed {alert.direction} {amount(alert.target)}
                  </span>
                  <span className="num">{amount(alert.triggeredPrice)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </WidgetFrame>
  );
}

function MoverList({
  title,
  rows,
  onOpenSymbol,
}: {
  title: string;
  rows: ReturnType<typeof useHoldings>["rows"];
  onOpenSymbol: (symbol: string) => void;
}) {
  return (
    <div>
      <span className="kicker">{title}</span>
      {rows.length ? (
        <ul className="ruled-list">
          {rows.map((row) => (
            <li key={`${row.symbol}:${row.currency}`} className="desk-line">
              <SymbolButton symbol={row.symbol} onOpen={onOpenSymbol} />
              <span className="muted desk-ellipsis">{row.quote?.name}</span>
              <Change value={row.quote?.percent} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta desk-none">None</p>
      )}
    </div>
  );
}

type AgendaItem = {
  key: string;
  tag: "Earnings" | "Ex-div" | "Drift" | "Bet" | "Low";
  symbol?: string;
  text: string;
  open?: DashboardState;
};

/** What needs a PM's attention today, from data that needs no model. */
function Agenda({
  workspace,
  rows,
  onOpenSymbol,
  onOpenView,
}: {
  workspace: Workspace;
  rows: ReturnType<typeof useHoldings>["rows"];
  onOpenSymbol: (symbol: string) => void;
  onOpenView: (state: DashboardState) => void;
}) {
  const { profiles } = useProfiles(rows.map((row) => row.symbol));
  const { data: benchmark } = useSWR<BenchmarkSectors>(
    rows.length ? "/api/benchmark" : null,
    api,
    { revalidateOnFocus: false, dedupingInterval: 3_600_000 },
  );
  const byCurrency = new Map<string, Holding[]>();
  for (const row of rows)
    if (row.marketValue != null && row.price != null)
      byCurrency.set(row.currency, [
        ...(byCurrency.get(row.currency) ?? []),
        {
          symbol: row.symbol,
          quantity: row.quantity,
          price: row.price,
          marketValue: row.marketValue,
          dayChange: row.dayChange,
        },
      ]);
  const main = [...byCurrency.values()].sort(
    (a, b) =>
      b.reduce((sum, item) => sum + Math.abs(item.marketValue), 0) -
      a.reduce((sum, item) => sum + Math.abs(item.marketValue), 0),
  )[0];
  const items: AgendaItem[] = [];

  for (const group of byCurrency.values())
    for (const event of catalysts(group, profiles, today(), 7))
      items.push({
        key: `${event.kind}:${event.symbol}`,
        tag: event.kind === "earnings" ? "Earnings" : "Ex-div",
        symbol: event.symbol,
        text: `${new Date(`${event.date}T00:00:00Z`).toLocaleDateString(
          "en-US",
          {
            weekday: "short",
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          },
        )} · ${event.weight.toFixed(1)}% of book${event.detail ? ` · ${event.detail}` : ""}`,
      });

  const price = new Map(rows.map((row) => [row.symbol, row.price]));
  for (const book of workspace.books) {
    const targets = book.targets ?? {};
    if (!Object.keys(targets).length) continue;
    const positions = positionsFor(
      workspace.trades.filter((trade) => trade.bookId === book.id),
    );
    const held = positions.filter((position) => position.quantity > 0);
    const shorted = new Set(
      positions.flatMap((item) => (item.quantity < 0 ? [item.symbol] : [])),
    );
    const values = held.flatMap((position) => {
      const last = price.get(position.symbol);
      return last == null
        ? []
        : [{ symbol: position.symbol, value: position.quantity * last }];
    });
    const nav = values.reduce((sum, item) => sum + item.value, 0);
    if (!nav) continue;
    const drifts = Object.entries(targets)
      .filter(([symbol]) => !shorted.has(symbol))
      .map(([symbol, target]) => ({
        symbol,
        drift:
          ((values.find((item) => item.symbol === symbol)?.value ?? 0) / nav) *
            100 -
          target,
      }))
      .filter((item) => Math.abs(item.drift) >= 2)
      .sort((a, b) => Math.abs(b.drift) - Math.abs(a.drift))
      .slice(0, 3);
    for (const item of drifts)
      items.push({
        key: `drift:${book.id}:${item.symbol}`,
        tag: "Drift",
        symbol: item.symbol,
        text: `${item.drift > 0 ? "+" : ""}${item.drift.toFixed(1)}pp from target in ${book.name}`,
        open: { view: "portfolio", portfolioTab: "rebalance" },
      });
  }

  if (main && benchmark)
    for (const bet of activeWeights(
      exposures(main, profiles, "sector"),
      benchmark.weights,
    )
      .filter((row) => row.benchmark > 0 && Math.abs(row.active) >= 5)
      .slice(0, 2))
      items.push({
        key: `bet:${bet.sector}`,
        tag: "Bet",
        text: `${bet.sector} ${bet.active > 0 ? "+" : ""}${bet.active.toFixed(1)}pp vs the S&P 500 (${bet.book.toFixed(1)}% against ${bet.benchmark.toFixed(1)}%)`,
        open: { view: "portfolio", portfolioTab: "overview" },
      });

  for (const row of rows) {
    const factor = unitFactor(row.quote?.currency, row.currency);
    const rawLow = profiles.get(row.symbol)?.low52;
    const low = rawLow != null && factor != null ? rawLow * factor : null;
    if (low && row.price != null && row.price <= low * 1.05)
      items.push({
        key: `low:${row.symbol}:${row.quantity < 0}`,
        tag: "Low",
        symbol: row.symbol,
        text: `${row.quantity < 0 ? "short, " : ""}within 5% of its 52-week low (${amount(low)})`,
      });
  }

  if (!items.length) return null;
  return (
    <div className="desk-agenda">
      <span className="kicker">Today’s agenda</span>
      <ul className="ruled-list">
        {items.slice(0, 8).map((item) => (
          <li key={item.key} className="desk-line" data-tag={item.tag}>
            <span className="desk-agenda-tag">{item.tag}</span>
            {item.symbol ? (
              <SymbolButton symbol={item.symbol} onOpen={onOpenSymbol} />
            ) : null}
            {item.open ? (
              <button
                type="button"
                className="desk-agenda-text desk-link"
                onClick={() => item.open && onOpenView(item.open)}
              >
                {item.text}
              </button>
            ) : (
              <span className="desk-agenda-text muted">{item.text}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
