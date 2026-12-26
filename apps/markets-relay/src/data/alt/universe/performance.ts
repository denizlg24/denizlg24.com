import { newYorkDate } from "../market-time";

export const windows = ["1W", "1M", "3M", "6M", "YTD", "1Y"] as const;
export type Window = (typeof windows)[number];

export type References = {
  /** Close each window is measured from; null without enough history. */
  closes: Record<Window, number | null>;
  /** Newest close seen, to notice a split since the references were taken. */
  latest: number;
};

/** The last day of each window's starting point, counting back from `session`. */
export function windowStarts(session: string): Record<Window, string> {
  const back = (months: number, days = 0) => {
    const date = new Date(`${session}T12:00:00Z`);
    const day = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() - months, 1);
    const last = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    ).getUTCDate();
    date.setUTCDate(Math.min(day, last) - days);
    return date.toISOString().slice(0, 10);
  };
  return {
    "1W": back(0, 7),
    "1M": back(1),
    "3M": back(3),
    "6M": back(6),
    YTD: `${Number(session.slice(0, 4)) - 1}-12-31`,
    "1Y": back(12),
  };
}

export function references(
  timestamps: number[],
  closes: (number | null)[],
  starts: Record<Window, string>,
  /** A day's move past this many times is a change of unit; nothing before it counts. */
  maxJump = Number.POSITIVE_INFINITY,
): References | null {
  const days: { date: string; close: number }[] = [];
  timestamps.forEach((timestamp, index) => {
    const close = closes[index];
    if (close == null || close <= 0) return;
    const before = days.at(-1)?.close ?? close;
    if (Math.max(close / before, before / close) > maxJump) days.length = 0;
    days.push({ date: newYorkDate(new Date(timestamp * 1000)), close });
  });
  const latest = days.at(-1);
  if (!latest) return null;
  const at = (start: string) => {
    for (let index = days.length - 1; index >= 0; index--)
      if (days[index]!.date <= start) return days[index]!.close;
    return null;
  };
  return {
    closes: {
      "1W": at(starts["1W"]),
      "1M": at(starts["1M"]),
      "3M": at(starts["3M"]),
      "6M": at(starts["6M"]),
      YTD: at(starts.YTD),
      "1Y": at(starts["1Y"]),
    },
    latest: latest.close,
  };
}

/** Both today's price and yesterday's close being far off the stored series means it was re-based. */
const REBASED = 0.4;

export function performance(
  reference: References | undefined,
  price: number | null,
  change: number | null,
): Record<Window, number | null> {
  const previous =
    price != null && change != null && change > -100
      ? price / (1 + change / 100)
      : price;
  const rebased =
    reference != null &&
    price != null &&
    previous != null &&
    Math.abs(price / reference.latest - 1) > REBASED &&
    Math.abs(previous / reference.latest - 1) > REBASED;
  const of = (window: Window) => {
    const start = rebased ? null : reference?.closes[window];
    return price != null && start ? (price / start - 1) * 100 : null;
  };
  return {
    "1W": of("1W"),
    "1M": of("1M"),
    "3M": of("3M"),
    "6M": of("6M"),
    YTD: of("YTD"),
    "1Y": of("1Y"),
  };
}
