"use client";

import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { useQuotes } from "@/components/market-widgets";
import { api, Empty, Failure, Loading } from "@/components/shared";
import { downloadCsv } from "@/lib/export";
import type { RelationNote } from "@/lib/models";
import {
  type Candidate,
  type Link,
  type LinkOrigin,
  linkOrigins,
  type OwnDisclosure,
  type SupplyContext,
  type Verified,
  type WebResearch,
} from "@/lib/supply-chain-types";
import type { SecurityFunction } from "@/lib/terminal";
import { amount, percent, tone } from "@/lib/utils";
import { SupplyGraph } from "./supply-graph";

type Check = { state: "pending" | "done" | "failed"; link: Link | null };
const CONCURRENCY = 3;

function useVerifications(ticker: string, list: Candidate[] | undefined) {
  const key = list?.map((item) => item.cik).join(",") ?? "";
  const [results, setResults] = useState<{
    key: string;
    checks: Record<string, Check>;
  }>({ key: "", checks: {} });
  useEffect(() => {
    if (!key) return;
    const ciks = key.split(",");
    const controller = new AbortController();
    let cursor = 0;
    const record = (cik: string, check: Check) =>
      setResults((current) => ({
        key,
        checks: {
          ...(current.key === key ? current.checks : {}),
          [cik]: check,
        },
      }));
    async function worker() {
      while (cursor < ciks.length && !controller.signal.aborted) {
        const cik = ciks[cursor++];
        try {
          const result = await api<Verified>(
            `/api/supply-chain?${new URLSearchParams({ symbol: ticker, part: "verify", cik })}`,
            { signal: controller.signal },
          );
          record(cik, { state: "done", link: result.link });
        } catch {
          if (!controller.signal.aborted)
            record(cik, { state: "failed", link: null });
        }
      }
    }
    void Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return () => controller.abort();
  }, [ticker, key]);
  if (!key) return {};
  const done = results.key === key ? results.checks : {};
  return Object.fromEntries(
    key
      .split(",")
      .map((cik): [string, Check] => [
        cik,
        done[cik] ?? { state: "pending", link: null },
      ]),
  );
}

const filingLabel = (link: Link) =>
  `${link.source.ticker ?? link.source.name} ${link.source.form}${link.source.filed ? ` · ${link.source.filed.slice(0, 7)}` : ""}`;

function LinkCard({
  link,
  company,
  select,
  change,
}: {
  link: Link;
  company: string;
  select: (symbol: string) => void;
  change: number | null | undefined;
}) {
  const shareText =
    link.share == null
      ? null
      : link.shareOf === "company"
        ? `${amount(link.share * 100)}% of ${company} revenue`
        : `${amount(link.share * 100)}% of its revenue from ${company}`;
  return (
    <li className="splc-card" data-role={link.role} data-tone={tone(change)}>
      <div className="splc-head">
        {link.ticker ? (
          <button
            type="button"
            className="security-link"
            onClick={() => link.ticker && select(link.ticker)}
          >
            {link.ticker}
          </button>
        ) : null}
        <strong>{link.counterparty}</strong>
        {change != null ? (
          <span className={tone(change)}>{percent(change)}</span>
        ) : null}
      </div>
      {shareText ? <p className="splc-share">{shareText}</p> : null}
      <details>
        <summary>
          {filingLabel(link)}
          {link.period ? ` · ${link.period}` : ""}
        </summary>
        <blockquote>“{link.quote}”</blockquote>
        <a href={link.source.url} target="_blank" rel="noreferrer">
          Open source <ExternalLink size={11} aria-hidden />
        </a>
      </details>
    </li>
  );
}

const originLabels: Record<LinkOrigin, string> = {
  filing: "Own filing",
  reverse: "Other filers",
  web: "Web",
  government: "Gov contracts",
  peers: "Industry peers",
  note: "Your notes",
};
const ORIGINS_KEY = "stockwatcher.splc.origins";
const nameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
export const linkKey = (owner: string, link: Link) =>
  `${owner}|${link.role}|${link.ticker ?? nameKey(link.counterparty)}`;

const modes = [
  ["graph", "Graph"],
  ["cards", "Columns"],
  ["table", "Table"],
] as const;
type Mode = (typeof modes)[number][0];
const MODE_KEY = "stockwatcher.splc.mode";

export function SupplyChain({
  ticker,
  select,
  openFunction,
  notes,
  saveNotes,
  hidden = [],
  saveHidden,
}: {
  ticker: string;
  select: (symbol: string) => void;
  openFunction?: (symbol: string, fn: SecurityFunction) => void;
  notes?: RelationNote[];
  saveNotes?: (next: RelationNote[]) => void;
  hidden?: string[];
  saveHidden?: (next: string[]) => void;
}) {
  const [origins, setOriginsState] = useState<Set<LinkOrigin>>(() => {
    try {
      const stored: unknown = JSON.parse(
        localStorage.getItem(ORIGINS_KEY) ?? "null",
      );
      if (Array.isArray(stored))
        return new Set(linkOrigins.filter((origin) => stored.includes(origin)));
    } catch {}
    return new Set(linkOrigins);
  });
  const toggleOrigin = (origin: LinkOrigin) => {
    const next = new Set(origins);
    if (next.has(origin)) next.delete(origin);
    else next.add(origin);
    setOriginsState(next);
    try {
      localStorage.setItem(ORIGINS_KEY, JSON.stringify([...next]));
    } catch {}
  };
  const [showHidden, setShowHidden] = useState(false);
  const [researching, setResearching] = useState(false);
  const [researchError, setResearchError] = useState<Error>();
  const [mode, setModeState] = useState<Mode>(() => {
    try {
      const stored = localStorage.getItem(MODE_KEY);
      return modes.find(([key]) => key === stored)?.[0] ?? "graph";
    } catch {
      return "graph";
    }
  });
  const setMode = (next: Mode) => {
    setModeState(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {}
  };
  const own = useSWR<OwnDisclosure>(
    `/api/supply-chain?${new URLSearchParams({ symbol: ticker, part: "own" })}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 0 },
  );
  const list = useSWR<Candidate[]>(
    `/api/supply-chain?${new URLSearchParams({ symbol: ticker, part: "candidates" })}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 1 },
  );
  const extra = useSWR<SupplyContext>(
    `/api/supply-chain?${new URLSearchParams({ symbol: ticker, part: "context" })}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 1 },
  );
  const web = useSWR<{ research: WebResearch | null }>(
    `/api/supply-chain?${new URLSearchParams({ symbol: ticker, part: "web" })}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 1 },
  );
  async function research(mode: "run" | "refresh") {
    setResearching(true);
    setResearchError(undefined);
    try {
      const result = await api<{ research: WebResearch | null }>(
        `/api/supply-chain?${new URLSearchParams({ symbol: ticker, part: "web", mode })}`,
      );
      await web.mutate(result, { revalidate: false });
    } catch (error) {
      setResearchError(error as Error);
    } finally {
      setResearching(false);
    }
  }
  const checks = useVerifications(ticker, own.error ? undefined : list.data);
  const verified = Object.values(checks).flatMap((check) =>
    check.link ? [check.link] : [],
  );
  const links = [
    ...(own.data?.links ?? []),
    ...verified,
    ...(web.data?.research?.links ?? []),
    ...(extra.data?.links ?? []),
  ];
  const grouped = new Map<string, Link[]>();
  const corroboration = new Map<string, Set<LinkOrigin>>();
  for (const link of links) {
    const key = linkKey(ticker, link);
    grouped.set(key, [...(grouped.get(key) ?? []), link]);
    const seen = corroboration.get(key) ?? new Set<LinkOrigin>();
    seen.add(link.origin);
    corroboration.set(key, seen);
  }
  // The row's citation and share come from an enabled source, preferring
  // one that states a share; "Seen in" still lists every source.
  const unique = new Map<string, Link>();
  for (const [key, list] of grouped) {
    const enabled = list.filter((link) => origins.has(link.origin));
    const pool = enabled.length ? enabled : list;
    unique.set(key, pool.find((link) => link.share != null) ?? pool[0]);
  }
  const hiddenSet = new Set(hidden);
  const counts = new Map<LinkOrigin, number>();
  for (const [key, set] of corroboration)
    if (!hiddenSet.has(key))
      for (const origin of set)
        counts.set(origin, (counts.get(origin) ?? 0) + 1);
  counts.set(
    "note",
    (notes ?? []).filter((note) => note.owner === ticker).length,
  );
  const hiddenHere = [...unique.keys()].filter((key) => hiddenSet.has(key));
  const all = [...unique.entries()]
    .filter(
      ([key]) =>
        [...(corroboration.get(key) ?? [])].some((origin) =>
          origins.has(origin),
        ) &&
        (showHidden || !hiddenSet.has(key)),
    )
    .map(([, link]) => link)
    .sort((a, b) => (b.share ?? -1) - (a.share ?? -1));
  const hide = (link: Link) => {
    if (!saveHidden) return;
    const key = linkKey(ticker, link);
    saveHidden(
      hiddenSet.has(key)
        ? hidden.filter((item) => item !== key)
        : [...hidden, key].slice(-1000),
    );
  };
  const research_ = web.data?.research;
  const symbols = all.flatMap((link) => (link.ticker ? [link.ticker] : []));
  const { data: quotes } = useQuotes([ticker, ...symbols], true);
  const move = new Map(
    quotes?.quotes.map((quote) => [quote.symbol, quote.percent]),
  );
  const self = quotes?.quotes.find((quote) => quote.symbol === ticker);
  const company = own.data?.filing.name ?? ticker;
  const pending = Object.values(checks).filter(
    (check) => check.state === "pending",
  ).length;
  const unconfirmed = (list.data ?? []).filter((item) => {
    const check = checks[item.cik];
    return check?.state === "done" && !check.link;
  });
  const column = (roles: Link["role"][]) =>
    all.filter((link) => roles.includes(link.role));
  const suppliers = column(["supplier"]);
  const customers = column(["customer"]);
  const others = column(["partner", "competitor"]);
  const card = (link: Link) => (
    <LinkCard
      key={`${link.role}-${link.counterparty}`}
      link={link}
      company={company}
      select={select}
      change={link.ticker ? move.get(link.ticker) : null}
    />
  );

  return (
    <div className="splc">
      {own.error ? (
        <Failure error={own.error} retry={() => void own.mutate()} />
      ) : null}
      <div className="splc-sources" role="group" aria-label="Sources">
        {linkOrigins.map((origin) => (
          <button
            key={origin}
            type="button"
            className="chip"
            aria-pressed={origins.has(origin)}
            onClick={() => toggleOrigin(origin)}
          >
            {originLabels[origin]} <b>{counts.get(origin) ?? 0}</b>
          </button>
        ))}
        {hiddenHere.length ? (
          <button
            type="button"
            className="chip"
            aria-pressed={showHidden}
            onClick={() => setShowHidden((value) => !value)}
          >
            Hidden <b>{hiddenHere.length}</b>
          </button>
        ) : null}
        <span className="splc-web">
          {research_ ? (
            <>
              Web researched{" "}
              {new Date(research_.researchedAt).toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
              })}
              {" · "}
              <button
                type="button"
                className="figure-link"
                disabled={researching}
                onClick={() => void research("refresh")}
              >
                {researching ? "Researching…" : "Refresh"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="chip splc-research"
              disabled={researching || web.isLoading}
              onClick={() => void research("run")}
            >
              {researching
                ? "Searching the web…"
                : `Research ${ticker} on the web`}
            </button>
          )}
        </span>
      </div>
      {researchError ? <Failure error={researchError} /> : null}
      <p className="term-source splc-status" role="status">
        {own.isLoading
          ? `Reading ${ticker}'s latest annual report…`
          : own.data
            ? `${own.data.filing.form} filed ${own.data.filing.filed}: ${own.data.links.length} disclosed relationships`
            : ""}
        {list.data
          ? ` · ${list.data.length} other filers name ${ticker} near customer/supplier language${pending ? `, checking ${pending}…` : ""}`
          : list.isLoading
            ? " · searching other filings…"
            : ""}
        {extra.data?.filer && extra.data.filer.via === "name"
          ? ` · SEC filer ${extra.data.filer.name} (${extra.data.filer.ticker})`
          : ""}
        {extra.data?.sources
          .filter((source) => source.count)
          .map((source) => ` · ${source.count} ${source.label.toLowerCase()}`)
          .join("") ?? ""}
      </p>
      <div className="term-toolbar">
        <div className="seg" role="group" aria-label="Supply chain view">
          {modes.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
            >
              {label}
            </button>
          ))}
        </div>
        {all.length ? (
          <button
            type="button"
            className="chip"
            onClick={() =>
              downloadCsv(
                all.map((link) => ({
                  counterparty: link.counterparty,
                  ticker: link.ticker ?? "",
                  role: link.role,
                  share: link.share,
                  shareOf: link.shareOf,
                  period: link.period ?? "",
                  filing: `${link.source.name} ${link.source.form} ${link.source.filed}`,
                  url: link.source.url,
                  quote: link.quote,
                })),
                `${ticker}-relationships`,
              )
            }
          >
            Export CSV
          </button>
        ) : null}
      </div>
      {mode === "graph" ? (
        <SupplyGraph
          key={ticker}
          ticker={ticker}
          company={company}
          links={all}
          loading={own.isLoading || pending > 0}
          select={select}
          openFunction={openFunction}
          notes={origins.has("note") ? notes : []}
          saveNotes={saveNotes}
          origins={origins}
        />
      ) : null}
      {mode === "table" ? (
        <div className="desk-table-wrap term-table-wrap">
          <table className="data-table term-table">
            <thead>
              <tr>
                <th>Counterparty</th>
                <th>Ticker</th>
                <th>Role</th>
                <th className="num">Share</th>
                <th className="num">Day</th>
                <th>Period</th>
                <th>Source</th>
                <th>Seen in</th>
                <th aria-label="Hide" />
              </tr>
            </thead>
            <tbody>
              {all.map((link) => (
                <tr
                  key={`${link.role}-${link.counterparty}`}
                  data-role={link.role}
                >
                  <td>{link.counterparty}</td>
                  <td>
                    {link.ticker ? (
                      <button
                        type="button"
                        className="security-link"
                        onClick={() => link.ticker && select(link.ticker)}
                      >
                        {link.ticker}
                      </button>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="splc-role">{link.role}</td>
                  <td className="num">
                    {link.share == null
                      ? "—"
                      : `${amount(link.share * 100)}%${link.shareOf === "counterparty" ? "*" : ""}`}
                  </td>
                  <td
                    className={`num ${tone(link.ticker ? move.get(link.ticker) : null)}`}
                  >
                    {link.ticker ? percent(move.get(link.ticker)) : "—"}
                  </td>
                  <td>{link.period ?? "—"}</td>
                  <td>
                    <a
                      href={link.source.url}
                      target="_blank"
                      rel="noreferrer"
                      title={link.quote}
                    >
                      {filingLabel(link)}
                    </a>
                  </td>
                  <td className="splc-seen">
                    {[...(corroboration.get(linkKey(ticker, link)) ?? [])]
                      .map((origin) => originLabels[origin])
                      .join(" · ")}
                  </td>
                  <td>
                    {saveHidden ? (
                      <button
                        type="button"
                        className="figure-link"
                        onClick={() => hide(link)}
                      >
                        {hiddenSet.has(linkKey(ticker, link)) ? "Show" : "Hide"}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="term-source">
            * share of the counterparty&apos;s revenue rather than {ticker}
            &apos;s.
          </p>
        </div>
      ) : null}
      {mode === "cards" ? (
        <div className="splc-grid">
          <section aria-label="Suppliers">
            <h3>Suppliers · sell to {ticker}</h3>
            {suppliers.length ? (
              <ul>{suppliers.map(card)}</ul>
            ) : (
              <Empty
                title={
                  pending || own.isLoading ? "Checking…" : "None disclosed"
                }
              />
            )}
          </section>
          <section className="splc-center" aria-label={company}>
            <div className="splc-self" data-tone={tone(self?.percent)}>
              <strong>{ticker}</strong>
              <span>{company}</span>
              {self ? (
                <span>
                  {amount(self.price)} {percent(self.percent)}
                </span>
              ) : null}
            </div>
            {others.length ? (
              <>
                <h3>Partners & competitors</h3>
                <ul>{others.map(card)}</ul>
              </>
            ) : null}
          </section>
          <section aria-label="Customers">
            <h3>Customers · buy from {ticker}</h3>
            {customers.length ? (
              <ul>{customers.map(card)}</ul>
            ) : own.isLoading || pending ? (
              <Loading message="Reading filings" />
            ) : (
              <Empty title="None disclosed" />
            )}
          </section>
        </div>
      ) : null}
      {unconfirmed.length ? (
        <details className="splc-unconfirmed">
          <summary>
            {unconfirmed.length} filers mention {ticker} without a stated
            commercial relationship
          </summary>
          <ul>
            {unconfirmed.map((item) => (
              <li key={item.cik}>
                {item.ticker ? (
                  <button
                    type="button"
                    className="security-link"
                    onClick={() => item.ticker && select(item.ticker)}
                  >
                    {item.ticker}
                  </button>
                ) : null}{" "}
                {item.name}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="term-source">
        Gathered from the company&apos;s own annual report (20-F for foreign
        listings), other SEC filers that name it, federal contract awards,
        industry peers, web research you run, and your own notes. Filing links
        quote the filing verbatim; web links quote the search result that names
        the counterparty. Hide anything wrong, and filter by source above.
      </p>
    </div>
  );
}
