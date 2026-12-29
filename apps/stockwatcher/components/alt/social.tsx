"use client";

import { Heart, MessageCircle } from "lucide-react";
import { useState } from "react";
import {
  Bar,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ScopeNote, useScope } from "@/components/markets/universe-scope";
import {
  Empty,
  Failure,
  Loading,
  SortHead,
  SymbolLink,
  useSort,
} from "@/components/shared";
import type {
  SocialBoard,
  SocialDay,
  SocialRow,
  SocialTicker,
} from "@/lib/alt/social/types";
import {
  type JudgedPost,
  stanceOf,
  summarizeTopics,
  type Talk,
  type Topic,
  topics,
} from "@/lib/talk/topics";
import { compact, number } from "@/lib/utils";
import {
  dateLabel,
  Gate,
  Provenance,
  Segment,
  Stat,
  Tip,
  useAlt,
} from "./market";
import { useStocktwitsTalk } from "./use-talk";

const MINUTE = 60_000;
const stamp = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const share = (value: number | null) =>
  value === null ? "—" : `${Math.round(value)}%`;
const signed = (value: number | null, unit = "") =>
  value === null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(1)}${unit}`;
const trend = (value: number | null) =>
  !value ? "" : value > 0 ? "positive" : "negative";
const versusWeek = (row: Pick<SocialRow, "bullish" | "bullishWeek">) =>
  row.bullish === null || row.bullishWeek === null
    ? null
    : row.bullish - row.bullishWeek;

function BullBar({ value }: { value: number | null }) {
  return (
    <span className="bull-bar">
      {value === null ? null : (
        <i style={{ inlineSize: `${value}%` }} aria-hidden />
      )}
      <b>{share(value)}</b>
    </span>
  );
}

/** What people talk about, by topic. Choosing one filters the posts below it. */
function Topics({
  talk,
  posts,
  topic,
  onTopic,
}: {
  talk: Pick<Talk, "topics" | "judged" | "pending">;
  /** How many posts the topics came from. */
  posts: number;
  topic: Topic | null;
  onTopic: (topic: Topic | null) => void;
}) {
  if (!talk.topics.length)
    return !posts ? null : talk.pending ? (
      <p className="scope-note" role="status">
        Reading what the posts are about
      </p>
    ) : talk.judged ? (
      <p className="scope-note">No post here says anything specific.</p>
    ) : null;
  return (
    <ul className="talk-topics" aria-label="What the posts are about">
      {talk.topics.map((item) => (
        <li key={item.topic}>
          <button
            type="button"
            aria-pressed={topic === item.topic}
            onClick={() => onTopic(topic === item.topic ? null : item.topic)}
          >
            <span className="talk-share">{share(item.share * 100)}</span>
            <strong>{topics[item.topic].label}</strong>
            <span className="talk-stance">
              <span className="positive">{item.bullish} bullish</span>{" "}
              <span className="negative">{item.bearish} bearish</span>
            </span>
            <span className="talk-top">{item.top.text}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function PostList({
  posts,
  select,
}: {
  posts: JudgedPost[];
  select?: (symbol: string) => void;
}) {
  if (!posts.length) return <Empty title="No posts" />;
  return (
    <ol className="talk-posts">
      {posts.map((post) => {
        const stance = stanceOf(post);
        const topic = post.judgement?.topic;
        return (
          <li key={post.id}>
            <p>{post.text}</p>
            <div>
              <a href={post.url} target="_blank" rel="noreferrer">
                @{post.author}
              </a>
              <time dateTime={post.time}>
                {stamp.format(new Date(post.time))}
              </time>
              <span title="Likes on StockTwits when last read">
                <Heart size={11} aria-hidden /> {post.likes}
                <span className="sr-only"> likes</span>
              </span>
              {post.replies ? (
                <span>
                  <MessageCircle size={11} aria-hidden /> {post.replies}
                  <span className="sr-only"> replies</span>
                </span>
              ) : null}
              {stance && stance !== "neutral" ? (
                <span
                  className={stance === "bullish" ? "positive" : "negative"}
                  title={
                    post.tag ? "Tagged by the author" : "Read from the text"
                  }
                >
                  {stance === "bullish" ? "Bullish" : "Bearish"}
                </span>
              ) : null}
              {topic && topic !== "noise" ? (
                <span>{topics[topic].label}</span>
              ) : null}
              {select
                ? post.symbols
                    .slice(0, 4)
                    .map((symbol) => (
                      <SymbolLink
                        key={symbol}
                        symbol={symbol}
                        select={select}
                      />
                    ))
                : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const sources = (talk: Talk) => (
  <p className="term-source">
    Posts from{" "}
    <a href="https://stocktwits.com" target="_blank" rel="noreferrer">
      StockTwits
    </a>
    , read {stamp.format(talk.fetchedAt)}
    {talk.stale ? " · stale, refresh failed" : ""}
    {talk.judged
      ? " · topics and untagged views are read by a small model and can be wrong"
      : ""}
  </p>
);

/** The day's best-liked posts across the trending tickers, by topic. */
export function LikedPosts({ select }: { select: (symbol: string) => void }) {
  const scope = useScope();
  const [topic, setTopic] = useState<Topic | null>(null);
  const { data, error, retry } = useStocktwitsTalk();
  if (!data)
    return error ? (
      <Failure error={error} retry={retry} />
    ) : (
      <Loading message="Loading posts" />
    );
  const posts = data.posts.filter(
    (post) => !scope.limited || post.symbols.some((item) => scope.has(item)),
  );
  return (
    <>
      <Topics
        talk={{ ...data, topics: summarizeTopics(posts) }}
        posts={posts.length}
        topic={topic}
        onTopic={setTopic}
      />
      <PostList
        posts={posts
          .filter((post) => !topic || post.judgement?.topic === topic)
          .slice(0, 60)}
        select={select}
      />
      <ScopeNote
        shown={posts.length}
        total={data.posts.length}
        noun="best-liked posts"
      />
      {sources(data)}
    </>
  );
}

const accessors = {
  rank: (row: SocialRow) => row.rank,
  symbol: (row: SocialRow) => row.symbol,
  bullish: (row: SocialRow) => row.bullish,
  week: versusWeek,
  activity: (row: SocialRow) => row.activity,
  change: (row: SocialRow) => row.activityChange,
  watchers: (row: SocialRow) => row.watchers,
};

function TrendingTable({
  rows,
  select,
}: {
  rows: SocialRow[];
  select: (symbol: string) => void;
}) {
  const { sorted, sort, toggle } = useSort(rows, accessors, {
    key: "rank",
    dir: "asc",
  });
  const head = { sort, toggle };
  if (!rows.length) return <Empty title="Nothing trending in this universe" />;
  return (
    <div className="desk-table-wrap">
      <table className="data-table term-table text-table">
        <thead>
          <tr>
            <SortHead label="#" column="rank" {...head} />
            <SortHead label="Ticker" column="symbol" {...head} />
            <SortHead label="Bullish" column="bullish" {...head} />
            <SortHead label="vs 7 days" column="week" numeric {...head} />
            <SortHead label="Messages" column="activity" numeric {...head} />
            <SortHead label="Δ day" column="change" numeric {...head} />
            <SortHead label="Watchers" column="watchers" numeric {...head} />
            <th>Why it is trending</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={row.symbol}>
              <td className="muted">{row.rank}</td>
              <td title={row.name}>
                <SymbolLink symbol={row.symbol} select={select} />
              </td>
              <td>
                <BullBar value={row.bullish} />
              </td>
              <td className="num">
                <span className={trend(versusWeek(row))}>
                  {signed(versusWeek(row))}
                </span>
              </td>
              <td className="num">{compact(row.activity)}</td>
              <td className="num">
                <span className={trend(row.activityChange)}>
                  {signed(row.activityChange, "%")}
                </span>
              </td>
              <td className="num">{compact(row.watchers)}</td>
              <td className="talk-why">{row.why ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StocktwitsBoard({
  select,
}: {
  select: (symbol: string) => void;
}) {
  const scope = useScope();
  const [view, setView] = useState<"trending" | "posts">("trending");
  const state = useAlt<SocialBoard>("stocktwits.board", {}, 5 * MINUTE);
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <Segment
          label="View"
          value={view}
          onChange={setView}
          options={[
            ["trending", "Trending tickers"],
            ["posts", "What people talk about"],
          ]}
        />
      </div>
      <Gate state={state}>
        {(result) => {
          const rows = scope.pick(result.data.trending, (row) => row.symbol);
          return (
            <>
              <dl className="talk-gauges">
                {result.data.market.map((row) => (
                  <Stat
                    key={row.symbol}
                    label={row.name}
                    value={
                      <>
                        {share(row.bullish)} bullish{" "}
                        <small className={trend(versusWeek(row))}>
                          {signed(versusWeek(row))}
                        </small>
                      </>
                    }
                  />
                ))}
              </dl>
              {view === "trending" ? (
                <>
                  <TrendingTable rows={rows} select={select} />
                  <ScopeNote
                    shown={rows.length}
                    total={result.data.trending.length}
                    noun="trending tickers"
                  />
                  <Provenance
                    result={result}
                    detail="bullish is StockTwits’ sentiment index, compared with its mean over the 7 days before; messages is its volume score"
                  />
                </>
              ) : (
                <LikedPosts select={select} />
              )}
            </>
          );
        }}
      </Gate>
    </div>
  );
}

const axisTick = { fill: "var(--muted-foreground)", fontSize: 11 };

function SentimentChart({ days }: { days: SocialDay[] }) {
  return (
    <div className="talk-chart">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={days}
          margin={{ top: 6, right: 0, bottom: 0, left: 0 }}
        >
          <XAxis
            dataKey="date"
            tickFormatter={(value: string) => dateLabel(value).slice(0, -5)}
            tickLine={false}
            axisLine={{ stroke: "var(--strong-border)" }}
            tick={axisTick}
            minTickGap={40}
          />
          <YAxis yAxisId="activity" hide />
          <YAxis
            yAxisId="bullish"
            orientation="right"
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tickFormatter={(value: number) => `${value}%`}
            width={40}
            tickLine={false}
            axisLine={false}
            tick={axisTick}
          />
          <ReferenceLine
            yAxisId="bullish"
            y={50}
            stroke="var(--strong-border)"
          />
          <Tooltip
            isAnimationActive={false}
            cursor={{ stroke: "var(--strong-border)" }}
            content={({ active, payload }) => {
              const day: SocialDay | undefined = payload?.[0]?.payload;
              if (!active || !day) return null;
              return (
                <Tip>
                  <span>{dateLabel(day.date)}</span>
                  <strong>{share(day.bullish)} bullish</strong>
                  <span>Messages {compact(day.activity)}</span>
                </Tip>
              );
            }}
          />
          <Bar
            yAxisId="activity"
            dataKey="activity"
            fill="var(--muted)"
            isAnimationActive={false}
          />
          <Line
            yAxisId="bullish"
            dataKey="bullish"
            type="monotone"
            stroke="var(--chart-1)"
            strokeWidth={1.5}
            dot={false}
            connectNulls
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function TickerPosts({ ticker }: { ticker: string }) {
  const [order, setOrder] = useState<"new" | "liked">("new");
  const [topic, setTopic] = useState<Topic | null>(null);
  const { data, error, retry } = useStocktwitsTalk(ticker);
  if (!data)
    return error ? (
      <Failure error={error} retry={retry} />
    ) : (
      <Loading message="Loading posts" />
    );
  const posts = data.posts.filter(
    (post) => !topic || post.judgement?.topic === topic,
  );
  return (
    <section className="term-block">
      <h3>What the latest {data.posts.length} posts are about</h3>
      <Topics
        talk={data}
        posts={data.posts.length}
        topic={topic}
        onTopic={setTopic}
      />
      <div className="term-toolbar">
        <Segment
          label="Order"
          value={order}
          onChange={setOrder}
          options={[
            ["new", "Newest"],
            ["liked", "Most liked"],
          ]}
        />
      </div>
      <PostList
        posts={
          order === "liked"
            ? [...posts].sort((a, b) => b.likes - a.likes)
            : posts
        }
      />
      {sources(data)}
    </section>
  );
}

export function StocktwitsView({ ticker }: { ticker: string }) {
  const state = useAlt<SocialTicker>(
    "stocktwits.ticker",
    { symbol: ticker },
    30 * MINUTE,
  );
  return (
    <div className="term-stack">
      <Gate state={state}>
        {(result) => {
          const { days } = result.data;
          const read = days.filter((day) => day.bullish !== null);
          const latest = read.at(-1);
          const before = read.slice(-8, -1);
          const week = before.length
            ? before.reduce((sum, day) => sum + (day.bullish ?? 0), 0) /
              before.length
            : null;
          const busy = days.filter((day) => day.activity !== null).at(-1);
          return (
            <section className="term-block">
              <dl className="talk-gauges">
                <Stat label="Bullish" value={share(latest?.bullish ?? null)} />
                <Stat label="7 days before" value={share(week)} />
                <Stat label="Messages score" value={number(busy?.activity)} />
                <Stat
                  label="Δ on the day before"
                  value={signed(busy?.activityChange ?? null, "%")}
                />
              </dl>
              {read.length ? (
                <SentimentChart days={days} />
              ) : (
                <Empty title="No sentiment for this ticker" />
              )}
              <Provenance
                result={result}
                detail="line: bullish share of tagged posts; bars: message volume score"
              />
            </section>
          );
        }}
      </Gate>
      <TickerPosts key={ticker} ticker={ticker} />
    </div>
  );
}
