"use client";

import { Check, Copy } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, Empty, Failure } from "@/components/shared";
import type { FlowContract } from "@/lib/alt/market/finviz-types";
import type {
  ExpiryRef,
  IvSource,
  OptionContract,
  OptionsChainResponse,
  OptionsHeader,
  OptionsSurface,
} from "@/lib/options-types";
import { compact } from "@/lib/utils";

export const CALL = "var(--chart-3)";
export const PUT = "var(--chart-2)";

const expiryFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const expiryYearFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});
const stampFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export const expiryLabel = (expiry: string) => {
  const date = new Date(`${expiry}T00:00:00Z`);
  return date.getUTCFullYear() === new Date().getUTCFullYear()
    ? expiryFormat.format(date)
    : expiryYearFormat.format(date);
};
export const stamp = (iso: string | null) =>
  iso ? stampFormat.format(new Date(iso)) : "—";

export const vol = (value: number | null | undefined, digits = 1) =>
  value == null ? "—" : `${(value * 100).toFixed(digits)}%`;
export const fixed = (value: number | null | undefined, digits = 2) =>
  value == null ? "—" : value.toFixed(digits);
export const count = (value: number | null | undefined) =>
  value == null ? "—" : value.toLocaleString("en-US");
export const ratioLabel = (value: number | null | undefined) =>
  value == null ? "—" : value >= 100 ? ">100x" : `${value.toFixed(1)}x`;
export const points = (value: number | null | undefined) =>
  value == null
    ? "—"
    : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)} pts`;
export const money = (
  value: number | null | undefined,
  currency: string | null = "USD",
) =>
  value == null
    ? "—"
    : currency === "USD"
      ? `${value < 0 ? "−" : ""}$${compact(Math.abs(value))}`
      : `${compact(value)} ${currency ?? ""}`.trim();

export const sourceNotes: Record<IvSource, string> = {
  yahoo: "Yahoo's figure, which matches the price",
  mid: "Solved from the bid/ask midpoint",
  last: "Solved from the session's last trade; there is no live quote",
  parity: "Taken from the out-of-the-money contract at this strike",
};

const options = {
  revalidateOnFocus: false,
  errorRetryCount: 1,
} as const;

export function useChain(symbol: string, expiries: string[]) {
  const query = new URLSearchParams({ symbol });
  if (expiries.length) query.set("expiry", expiries.join(","));
  return useSWR<OptionsChainResponse>(`/api/options?${query}`, api, {
    ...options,
    keepPreviousData: true,
    refreshInterval: 120_000,
  });
}

export const useSurface = (symbol: string, enabled = true) =>
  useSWR<OptionsSurface>(
    enabled
      ? `/api/options?${new URLSearchParams({ symbol, view: "surface" })}`
      : null,
    api,
    options,
  );

export const isMissing = (error: unknown) =>
  error instanceof Error && "status" in error && error.status === 404;

export function OptionsError({
  error,
  ticker,
  retry,
}: {
  error: Error;
  ticker: string;
  retry: () => void;
}) {
  return isMissing(error) ? (
    <Empty title={`${ticker} has no listed options`}>
      Yahoo Finance lists options mainly for US stocks, funds and indices.
    </Empty>
  ) : (
    <Failure error={error} retry={retry} />
  );
}

export function Stat({
  label,
  value,
  sub,
  hint,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  hint?: string;
}) {
  return (
    <div title={hint}>
      <dt>{label}</dt>
      <dd>
        {value}
        {sub ? <small className="muted"> {sub}</small> : null}
      </dd>
    </div>
  );
}

export function QuoteNote({ header }: { header: OptionsHeader }) {
  if (header.quoted) return null;
  return (
    <p className="opt-note" role="note">
      Most contracts have no live bid or ask. Prices are last trades from the{" "}
      {expiryLabel(header.session)} session, and volatility and greeks are
      estimated from them.
    </p>
  );
}

export function HeaderSource({
  header,
  children,
}: {
  header: OptionsHeader;
  children?: ReactNode;
}) {
  return (
    <p className="term-source">
      Yahoo Finance options, delayed
      {header.currency ? ` · ${header.currency}` : ""} · underlying{" "}
      {stamp(header.spotTime)} · volume of {expiryLabel(header.session)} ·
      fetched {stamp(header.fetchedAt)}. {children}
    </p>
  );
}

export function CopySymbol({
  contract,
  compact: iconOnly = false,
}: {
  contract: string;
  /** Only the icon, where the row already names the contract. */
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  if (!contract) return <>—</>;
  const Icon = copied ? Check : Copy;
  return (
    <button
      type="button"
      className="opt-copy"
      title={`Copy ${contract}`}
      aria-label={`Copy ${contract}`}
      onClick={() =>
        void navigator.clipboard
          .writeText(contract)
          .then(() => setCopied(true))
          .catch(() => setCopied(false))
      }
    >
      {iconOnly ? null : <span>{contract}</span>}
      <Icon size={11} aria-hidden />
      <span className="sr-only" role="status">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}

export function SideTag({ side }: { side: "call" | "put" }) {
  return (
    <span className="opt-side" data-side={side}>
      {side === "call" ? "Call" : "Put"}
    </span>
  );
}

export function CallPutBar({ call, put }: { call: number; put: number }) {
  const total = call + put;
  if (!total) return <span className="muted">—</span>;
  const share = (call / total) * 100;
  return (
    <span
      className="opt-split"
      title={`Calls ${share.toFixed(0)}%, puts ${(100 - share).toFixed(0)}%`}
    >
      <i style={{ width: `${share}%`, background: CALL }} />
      <i style={{ flex: 1, background: PUT }} />
    </span>
  );
}

export type FlowRow = Pick<
  FlowContract,
  | "contract"
  | "side"
  | "strike"
  | "expiry"
  | "last"
  | "volume"
  | "ratio"
  | "premium"
  | "iv"
  | "lastTrade"
> & { openInterest: number | null };

export const contractCsv = (item: OptionContract) => ({
  contract: item.contract,
  side: item.side,
  expiry: item.expiry,
  strike: item.strike,
  bid: item.bid,
  ask: item.ask,
  last: item.last,
  change: item.change,
  volume: item.volume,
  openInterest: item.openInterest,
  volumeOverOpenInterest: item.ratio,
  premium: item.premium,
  impliedVolatility: item.iv,
  volatilitySource: item.ivSource,
  delta: item.greeks?.delta,
  gamma: item.greeks?.gamma,
  thetaPerDay: item.greeks?.theta,
  vegaPerPoint: item.greeks?.vega,
  rhoPerPoint: item.greeks?.rho,
  vannaPerPoint: item.greeks?.vanna,
  lastTrade: item.lastTrade,
});

export const axisTick = { fill: "var(--muted-foreground)", fontSize: 11 };

export function Tip({
  title,
  rows,
}: {
  title: ReactNode;
  rows: { name: string; value: string; color?: string }[];
}) {
  return (
    <div className="quant-tip">
      <b>{title}</b>
      {rows.map((row) => (
        <span key={row.name} className="opt-tip-row">
          {row.color ? (
            <i style={{ background: row.color }} aria-hidden />
          ) : null}
          {row.name} <b>{row.value}</b>
        </span>
      ))}
    </div>
  );
}

export function Legend({
  items,
}: {
  items: { name: string; color: string; dashed?: boolean }[];
}) {
  return (
    <ul className="quant-legend opt-legend">
      {items.map((item) => (
        <li key={item.name}>
          <i
            aria-hidden
            style={{
              borderTopColor: item.color,
              borderTopStyle: item.dashed ? "dashed" : "solid",
            }}
          />
          {item.name}
        </li>
      ))}
    </ul>
  );
}

/** Every listed expiry as one scrolling row; `max` above 1 lets several stay on. */
export function ExpiryStrip({
  expiries,
  selected,
  onChange,
  max = 1,
}: {
  expiries: ExpiryRef[];
  selected: string[];
  onChange: (expiries: string[]) => void;
  max?: number;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const first = selected[0];
  useEffect(() => {
    const box = strip.current;
    const chip = box?.querySelector<HTMLElement>(`[data-expiry="${first}"]`);
    if (!box || !chip) return;
    const start = chip.offsetLeft - box.offsetLeft;
    if (
      start < box.scrollLeft ||
      start + chip.offsetWidth > box.scrollLeft + box.clientWidth
    )
      box.scrollLeft = start;
  }, [first]);
  return (
    <div
      ref={strip}
      className="opt-expiries"
      role="group"
      aria-label={max > 1 ? `Expiries, up to ${max}` : "Expiry"}
    >
      {expiries.map(({ expiry, daysToExpiry }) => {
        const active = selected.includes(expiry);
        return (
          <button
            key={expiry}
            data-expiry={expiry}
            type="button"
            className="chip"
            aria-pressed={active}
            disabled={max > 1 && !active && selected.length >= max}
            onClick={() => {
              if (max === 1) return onChange([expiry]);
              const next = active
                ? selected.filter((item) => item !== expiry)
                : [...selected, expiry].sort();
              if (next.length) onChange(next);
            }}
          >
            {expiryLabel(expiry)} <small>{daysToExpiry}d</small>
          </button>
        );
      })}
    </div>
  );
}
