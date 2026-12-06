"use client";

import type { HoldingProfile } from "@/lib/portfolio-analytics";
import { today } from "@/lib/utils";

const daysUntil = (date: string) =>
  Math.round(
    (new Date(`${date}T00:00:00Z`).getTime() -
      new Date(`${today()}T00:00:00Z`).getTime()) /
      864e5,
  );

/** Sector and the next dated event, under a position's symbol. */
export function PositionTags({ profile }: { profile?: HoldingProfile }) {
  if (!profile) return null;
  const earnings = profile.nextEarnings?.date;
  const reportsIn = earnings ? daysUntil(earnings) : null;
  const exIn = profile.exDividendDate
    ? daysUntil(profile.exDividendDate)
    : null;
  const sector =
    profile.sector ?? (profile.assetType === "etf" ? "ETF" : profile.assetType);
  return (
    <span className="pos-tags">
      {sector ? <span>{sector}</span> : null}
      {reportsIn != null && reportsIn >= 0 && reportsIn <= 30 ? (
        <span
          className="pos-tag-event"
          title={`Reports ${earnings}`}
          data-soon={reportsIn <= 7 || undefined}
        >
          ERN {reportsIn === 0 ? "today" : `${reportsIn}d`}
        </span>
      ) : null}
      {exIn != null && exIn >= 0 && exIn <= 14 ? (
        <span
          className="pos-tag-div"
          title={`Ex-dividend ${profile.exDividendDate}`}
        >
          EX-DIV {exIn === 0 ? "today" : `${exIn}d`}
        </span>
      ) : null}
    </span>
  );
}

/** Where the last price sits in its 52-week range. */
export function RangeBar({
  price,
  profile,
}: {
  price: number | null;
  profile?: HoldingProfile;
}) {
  const low = profile?.low52;
  const high = profile?.high52;
  if (price == null || low == null || high == null || high <= low) return null;
  const at = Math.min(1, Math.max(0, (price - low) / (high - low)));
  return (
    <span
      className="pos-range"
      title={`52-week range ${low.toFixed(2)}–${high.toFixed(2)} · ${Math.round(at * 100)}% of the way up`}
      aria-label={`${Math.round(at * 100)}% of 52-week range`}
    >
      <i style={{ left: `${at * 100}%` }} />
    </span>
  );
}
