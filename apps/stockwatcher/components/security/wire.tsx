"use client";

import { ExternalLink } from "lucide-react";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { Segment } from "@/components/alt/market";
import { LikedPosts } from "@/components/alt/social";
import { ScopeNote, useScope } from "@/components/markets/universe-scope";
import { api, Empty, Failure, Loading } from "@/components/shared";
import type { Workspace } from "@/lib/models";
import { importance, type JudgedStory } from "@/lib/news/importance";
import { type Topic, topicKeys, topics } from "@/lib/talk/topics";
import { performanceOf, relativeVolume } from "@/lib/universe";
import { symbolPattern } from "@/lib/universes";

type Source = "watchlists" | "positions" | "universe" | "trending" | "custom";
type Order = "latest" | "important" | "liked";
const orders: readonly (readonly [Order, string])[] = [
  ["latest", "Latest"],
  ["important", "Most important"],
  ["liked", "Most liked posts"],
];
const sources: [Source, string][] = [
  ["watchlists", "Watchlists"],
  ["positions", "Positions"],
  ["universe", "Universe movers"],
  ["trending", "Trending"],
  ["custom", "Custom"],
];

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
});
const dayLabel = (time: number) => {
  const date = new Date(time * 1000);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(date);
};
const ago = (time: number) => {
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - time) / 60));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
};

export function NewsWire({
  watchlists,
  trades,
  initial,
  select,
}: {
  watchlists: Workspace["watchlists"];
  trades: Workspace["trades"];
  initial?: string[];
  select: (symbol: string) => void;
}) {
  const [source, setSource] = useState<Source>(
    initial?.length ? "custom" : watchlists.length ? "watchlists" : "trending",
  );
  const [order, setOrder] = useState<Order>("latest");
  const [topic, setTopic] = useState<Topic | null>(null);
  const scope = useScope();
  const [custom, setCustom] = useState<string[]>(initial ?? []);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<{
    previous: Set<string> | null;
    current: Set<string> | null;
  }>({
    previous: null,
    current: null,
  });
  /** The universe's biggest moves on the most unusual volume: where news is likely. */
  const movers = useMemo(() => {
    const unusual = (row: (typeof scope.rows)[number]) =>
      Math.abs(performanceOf(row, "1D") ?? 0) * (relativeVolume(row) ?? 0);
    return [...scope.rows]
      .sort((a, b) => unusual(b) - unusual(a))
      .slice(0, 40)
      .map((row) => row.symbol);
  }, [scope.rows]);
  const symbols = useMemo(() => {
    if (source === "watchlists")
      return [...new Set(watchlists.flatMap((list) => list.symbols))].slice(
        0,
        40,
      );
    if (source === "positions")
      return [...new Set(trades.map((trade) => trade.symbol))].slice(0, 40);
    if (source === "custom") return custom;
    if (source === "universe") return movers;
    return [];
  }, [source, watchlists, trades, custom, movers]);
  const key =
    source === "trending" || symbols.length
      ? `/api/wire?${new URLSearchParams({ symbols: symbols.join(",") })}`
      : null;
  const { data, error, isLoading, mutate } = useSWR<{
    items: JudgedStory[];
    pending: number;
    judged: boolean;
    trending: string[];
    symbols: string[];
  }>(key, api, {
    refreshInterval: (latest) => (latest?.pending ? 6_000 : 120_000),
    revalidateOnFocus: false,
    keepPreviousData: true,
    onSuccess: (result) =>
      setSnapshot((prior) => ({
        previous: prior.current,
        current: new Set(result.items.map((item) => item.id)),
      })),
  });
  const fresh = useMemo(() => {
    const { previous, current } = snapshot;
    if (!previous || !current) return new Set<string>();
    return new Set([...current].filter((id) => !previous.has(id)));
  }, [snapshot]);
  const counts = useMemo(() => {
    const tally = new Map<string, number>();
    for (const item of data?.items ?? [])
      for (const symbol of item.symbols)
        tally.set(symbol, (tally.get(symbol) ?? 0) + 1);
    return [...tally.entries()].sort((a, b) => b[1] - a[1]);
  }, [data]);
  const needle = query.trim().toLowerCase();
  const all = data?.items ?? [];
  const scoped =
    source === "trending"
      ? all.filter((item) => item.symbols.some((symbol) => scope.has(symbol)))
      : all;
  const topicCounts = topicKeys.flatMap((key) => {
    const count = scoped.filter((item) => item.judgement?.topic === key).length;
    return count && key !== "noise" ? [[key, count] as const] : [];
  });
  const items = scoped.filter(
    (item) =>
      (!topic || item.judgement?.topic === topic) &&
      (!only || item.symbols.includes(only)) &&
      (!needle ||
        item.title.toLowerCase().includes(needle) ||
        item.publisher.toLowerCase().includes(needle)),
  );
  if (order === "important")
    items.sort((a, b) => importance(b) - importance(a));

  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <div className="row-actions">
          <Segment
            label="Order"
            value={order}
            onChange={setOrder}
            options={orders}
          />
          {order === "liked" ? null : (
            <>
              <div className="seg" role="group" aria-label="News source">
                {sources.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={source === key}
                    onClick={() => setSource(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {source === "custom" ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const added = text
                      .toUpperCase()
                      .split(/[\s,]+/)
                      .filter((item) => symbolPattern.test(item));
                    setCustom([...new Set([...custom, ...added])].slice(0, 40));
                    setText("");
                  }}
                >
                  <input
                    className="studio-select"
                    placeholder="Add tickers"
                    value={text}
                    onChange={(event) =>
                      setText(event.target.value.toUpperCase())
                    }
                    aria-label="Add tickers"
                  />
                </form>
              ) : null}
              <input
                className="studio-select"
                placeholder="Filter headlines"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Filter headlines"
              />
            </>
          )}
        </div>
        {order === "liked" ? null : (
          <span className="term-source">
            {items.length} stories · refreshes every 2 minutes
            {fresh.size ? ` · ${fresh.size} new` : ""}
          </span>
        )}
      </div>
      {order === "liked" ? (
        <LikedPosts select={select} />
      ) : (
        <>
          {topicCounts.length ? (
            <div
              className="wire-symbols"
              role="group"
              aria-label="Filter by topic"
            >
              {topicCounts.map(([key, count]) => (
                <button
                  key={key}
                  type="button"
                  className="chip"
                  aria-pressed={topic === key}
                  onClick={() => setTopic(topic === key ? null : key)}
                >
                  {topics[key].label} <small>{count}</small>
                </button>
              ))}
            </div>
          ) : null}
          {counts.length ? (
            <div
              className="wire-symbols"
              role="group"
              aria-label="Filter by symbol"
            >
              {only ? (
                <button
                  type="button"
                  className="chip"
                  onClick={() => setOnly(null)}
                >
                  All
                </button>
              ) : null}
              {counts.slice(0, 30).map(([symbol, count]) => (
                <button
                  key={symbol}
                  type="button"
                  className="chip"
                  aria-pressed={only === symbol}
                  onClick={() => setOnly(only === symbol ? null : symbol)}
                >
                  {symbol} <small>{count}</small>
                </button>
              ))}
            </div>
          ) : null}
          {source === "custom" && !custom.length ? (
            <Empty title="Add tickers to follow" />
          ) : source !== "trending" && !symbols.length ? (
            <Empty
              title={
                source === "watchlists"
                  ? "No watchlist symbols"
                  : source === "universe"
                    ? "The universe is still loading"
                    : "No positions"
              }
            />
          ) : error ? (
            <Failure error={error} retry={() => void mutate()} />
          ) : isLoading && !data ? (
            <Loading message="Loading headlines" />
          ) : !items.length ? (
            <Empty title="No stories" />
          ) : (
            <ol className="wire">
              {items.map((item, index) => {
                const label = dayLabel(item.time);
                const header =
                  order === "latest" &&
                  (index === 0 || dayLabel(items[index - 1].time) !== label)
                    ? label
                    : null;
                const read = item.judgement;
                return (
                  <li
                    key={item.id}
                    data-fresh={fresh.has(item.id) || undefined}
                  >
                    {header ? <h3 className="wire-day">{header}</h3> : null}
                    <div className="wire-row">
                      <time
                        dateTime={new Date(item.time * 1000).toISOString()}
                        title={new Date(item.time * 1000).toLocaleString()}
                      >
                        {clock.format(item.time * 1000)}
                        <small>{ago(item.time)}</small>
                      </time>
                      <span className="wire-tickers">
                        {item.symbols.slice(0, 4).map((symbol) => (
                          <button
                            key={symbol}
                            type="button"
                            className="security-link"
                            onClick={() => select(symbol)}
                          >
                            {symbol}
                          </button>
                        ))}
                      </span>
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="wire-title"
                      >
                        {item.title}
                        <ExternalLink size={11} aria-hidden />
                      </a>
                      <span
                        className="wire-about"
                        data-material={read?.material || undefined}
                      >
                        {read?.topic && read.topic !== "noise"
                          ? topics[read.topic].label
                          : ""}
                        {read?.stance && read.stance !== "neutral" ? (
                          <i
                            className={
                              read.stance === "bullish"
                                ? "positive"
                                : "negative"
                            }
                            title={
                              read.stance === "bullish"
                                ? "Good for the share price"
                                : "Bad for the share price"
                            }
                          >
                            {read.stance === "bullish" ? " ▲" : " ▼"}
                            <span className="sr-only">
                              {read.stance === "bullish"
                                ? "positive"
                                : "negative"}
                            </span>
                          </i>
                        ) : null}
                      </span>
                      <span className="wire-publisher">
                        {item.publisher}
                        {item.reports ? ` +${item.reports - 1}` : ""}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {source === "trending" && data?.trending.length ? (
            <p className="term-source">
              Trending on Yahoo Finance: {data.trending.join(", ")}
            </p>
          ) : null}
          {source === "trending" ? (
            <ScopeNote
              shown={scoped.length}
              total={all.length}
              noun="stories"
            />
          ) : null}
          <p className="term-source">
            Headlines from SEC filings, press wires, Finnhub, Yahoo Finance,
            Stocktwits, Google News and GDELT, one line per story; +1 is another
            source that carried it.
            {data?.judged
              ? " Topics are read from the headline by a small model and can be wrong. Most important puts new facts that could move the price first; publishers share no reader votes."
              : ""}
          </p>
        </>
      )}
    </div>
  );
}
