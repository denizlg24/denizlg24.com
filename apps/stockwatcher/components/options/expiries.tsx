"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Segment } from "@/components/alt/market";
import { type ExpiryKind, expiryKind } from "@/lib/options-analytics";
import type { ExpiryRef, ExpiryStats } from "@/lib/options-types";
import { compact } from "@/lib/utils";
import { vol } from "./parts";

const monthFormat = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  timeZone: "UTC",
});
const kinds = [
  ["all", "All"],
  ["weekly", "Weeklies"],
  ["monthly", "Monthlies"],
  ["leaps", "LEAPS"],
] as const;
type Filter = (typeof kinds)[number][0];
const kindNames: Record<ExpiryKind, string> = {
  weekly: "Weekly",
  monthly: "Standard monthly",
  leaps: "LEAPS, a year or more out",
};

/**
 * Every listed expiry, grouped by month, with what each one prices: its
 * at-the-money volatility, the move that implies and how much is open in it.
 */
export function ExpiryPicker({
  expiries,
  terms,
  selected,
  onChange,
  max = 1,
}: {
  expiries: ExpiryRef[];
  /** Arrive after the dates; the columns fill in when they do. */
  terms: ExpiryStats[] | undefined;
  selected: string[];
  onChange: (expiries: string[]) => void;
  max?: number;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const strip = useRef<HTMLDivElement>(null);
  const first = selected[0];
  const listed = useMemo(() => expiries.map((item) => item.expiry), [expiries]);
  const stats = new Map(terms?.map((term) => [term.expiry, term]));
  const open = (term: ExpiryStats | undefined) =>
    term ? term.callOpenInterest + term.putOpenInterest : 0;
  const most = Math.max(1, ...(terms ?? []).map(open));
  const items = expiries.map((item) => ({
    ...item,
    kind: expiryKind(item.expiry, item.daysToExpiry, listed),
  }));
  const present = new Set(items.map((item) => item.kind));
  const shown = items.filter(
    (item) =>
      filter === "all" ||
      item.kind === filter ||
      (filter === "monthly" && item.kind === "leaps") ||
      selected.includes(item.expiry),
  );
  const months = [
    ...shown
      .reduce((groups, item) => {
        const key = item.expiry.slice(0, 7);
        groups.set(key, [...(groups.get(key) ?? []), item]);
        return groups;
      }, new Map<string, typeof shown>())
      .entries(),
  ];

  useEffect(() => {
    const box = strip.current;
    const column = box?.querySelector<HTMLElement>(`[data-expiry="${first}"]`);
    if (!box || !column) return;
    const start = column.offsetLeft - box.offsetLeft;
    if (
      start < box.scrollLeft ||
      start + column.offsetWidth > box.scrollLeft + box.clientWidth
    )
      box.scrollLeft = start - box.clientWidth / 3;
  }, [first]);

  const pick = (expiry: string) => {
    if (max === 1) return onChange([expiry]);
    const next = selected.includes(expiry)
      ? selected.filter((item) => item !== expiry)
      : [...selected, expiry].sort();
    if (next.length) onChange(next);
  };

  return (
    <div className="opt-picker">
      <Segment
        label="Kind of expiry"
        value={filter}
        onChange={setFilter}
        options={kinds.filter(([key]) => key === "all" || present.has(key))}
      />
      <div
        ref={strip}
        className="opt-months"
        role="group"
        aria-label={max > 1 ? `Expiries, up to ${max}` : "Expiry"}
      >
        {months.map(([month, group]) => (
          <div key={month} className="opt-month">
            <span className="opt-month-name">
              {monthFormat.format(Date.parse(`${month}-01`))}
            </span>
            <div className="opt-month-days">
              {group.map((item) => {
                const term = stats.get(item.expiry);
                const active = selected.includes(item.expiry);
                return (
                  <button
                    key={item.expiry}
                    type="button"
                    className="opt-day"
                    data-expiry={item.expiry}
                    data-kind={item.kind}
                    aria-pressed={active}
                    disabled={max > 1 && !active && selected.length >= max}
                    title={`${kindNames[item.kind]}, ${item.daysToExpiry} days${term ? `, ${compact(open(term))} contracts open` : ""}`}
                    onClick={() => pick(item.expiry)}
                  >
                    <b>{dayFormat.format(Date.parse(item.expiry))}</b>
                    <small>{item.daysToExpiry}d</small>
                    <span>{term ? vol(term.atmIv) : " "}</span>
                    <small>
                      {term?.impliedMovePercent == null
                        ? " "
                        : `±${term.impliedMovePercent.toFixed(1)}%`}
                    </small>
                    <i
                      aria-hidden
                      style={{ width: `${(open(term) / most) * 100}%` }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <p className="term-source">
        Each expiry shows its days left, at-the-money volatility and expected
        move. The bar is its share of open interest; standard monthlies are
        bold.
      </p>
    </div>
  );
}
