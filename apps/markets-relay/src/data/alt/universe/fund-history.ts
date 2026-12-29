import { z } from "zod";
import { yahooJson } from "../../yahoo/http";
import { AltUnavailable } from "../types";

/** What ten years of weekly prices and payments say about one fund. */
export const fundHistorySchema = z.object({
  /** Closes three and five years before the last one; null without that history. */
  close3Y: z.number().nullable(),
  close5Y: z.number().nullable(),
  /** The close they are compared with, to notice a split since. */
  latest: z.number(),
  /** Paid per share over the year to the last payment, and over the years before it. */
  paid: z.number().nullable(),
  paid1Y: z.number().nullable(),
  paid3Y: z.number().nullable(),
  lastPaid: z.string().nullable(),
});
export type FundHistory = z.infer<typeof fundHistorySchema>;

export type Payment = { at: number; amount: number };
const DAY = 86_400_000;
const YEAR = 365.25 * DAY;
/**
 * A year of payments counted back from one of them. Short of 365 days, so the
 * payment of a year earlier, whose date moves by a week or so, stays out.
 */
const SPAN = 345 * DAY;
const SLACK = 25 * DAY;
/** Of the price, in one payment: past it a share class was wound up or exchanged. */
const MAX_PAYMENT = 0.5;
/** Without a payment for this long a fund no longer pays. */
const LAPSED = 400 * DAY;

const yearTo = (payments: Payment[], end: Payment) =>
  payments.filter(({ at }) => at > end.at - SPAN && at <= end.at);

/** What the year ending `years` before the last payment paid, if all of it is on record. */
function paidYear(payments: Payment[], years: number): number | null {
  const [first] = payments;
  const last = payments.at(-1);
  if (!first || !last) return null;
  const target = last.at - years * YEAR;
  const end = payments.reduce((best, payment) =>
    Math.abs(payment.at - target) < Math.abs(best.at - target) ? payment : best,
  );
  if (Math.abs(end.at - target) > SLACK) return null;
  const year = yearTo(payments, end);
  const complete =
    first.at <= end.at - SPAN || year.length >= yearTo(payments, last).length;
  return complete
    ? year.reduce((total, { amount }) => total + amount, 0)
    : null;
}

const yearsBefore = (at: number, years: number) => {
  const date = new Date(at);
  return date.setUTCFullYear(date.getUTCFullYear() - years);
};

const closeBefore = (
  points: { at: number; close: number }[],
  target: number,
) => {
  let found: number | null = null;
  for (const point of points) {
    if (point.at > target) break;
    found = point.close;
  }
  return found;
};

export function fundHistory(
  prices: { at: number; close: number }[],
  payments: Payment[],
  /** A move between two points past this many times is a change of unit; nothing before it counts. */
  maxJump = Number.POSITIVE_INFINITY,
  now = Date.now(),
): FundHistory | null {
  const points: typeof prices = [];
  for (const point of prices) {
    const before = points.at(-1)?.close ?? point.close;
    if (Math.max(point.close / before, before / point.close) > maxJump)
      points.length = 0;
    points.push(point);
  }
  const latest = points.at(-1);
  if (!latest) return null;
  const paying = payments
    .filter(({ amount }) => amount > 0 && amount < latest.close * MAX_PAYMENT)
    .sort((a, b) => a.at - b.at);
  const lastPayment = paying.at(-1);
  const pays = lastPayment !== undefined && now - lastPayment.at < LAPSED;
  return {
    close3Y: closeBefore(points, yearsBefore(latest.at, 3)),
    close5Y: closeBefore(points, yearsBefore(latest.at, 5)),
    latest: latest.close,
    paid: pays ? paidYear(paying, 0) : null,
    paid1Y: pays ? paidYear(paying, 1) : null,
    paid3Y: pays ? paidYear(paying, 3) : null,
    lastPaid: lastPayment
      ? new Date(lastPayment.at).toISOString().slice(0, 10)
      : null,
  };
}

const chartSchema = z.object({
  chart: z.object({
    result: z.tuple([
      z.object({
        timestamp: z.array(z.number()).optional(),
        events: z
          .object({
            dividends: z
              .record(
                z.string(),
                z.object({ amount: z.number(), date: z.number() }),
              )
              .optional(),
          })
          .optional(),
        indicators: z.object({
          quote: z.array(
            z.object({ close: z.array(z.number().nullable()).optional() }),
          ),
        }),
      }),
    ]),
  }),
});

/** Null when Yahoo has no chart for the symbol. */
export async function readFundHistory(
  symbol: string,
  maxJump?: number,
): Promise<FundHistory | null> {
  const body = await yahooJson(
    `/v8/finance/chart/${encodeURIComponent(symbol)}`,
    { range: "10y", interval: "1wk", events: "div" },
  ).catch((error: unknown) => {
    if (error instanceof AltUnavailable && error.status === 404) return null;
    throw error;
  });
  if (!body) return null;
  const [chart] = chartSchema.parse(body).chart.result;
  const closes = chart.indicators.quote[0]?.close ?? [];
  const now = Date.now();
  const points = (chart.timestamp ?? []).flatMap((seconds, index) => {
    const close = closes[index];
    // A week is stamped with its Monday and holds its Friday's close.
    const at = Math.min(seconds * 1000 + 4 * DAY, now);
    return close != null && close > 0 ? [{ at, close }] : [];
  });
  const payments = Object.values(chart.events?.dividends ?? {}).map(
    ({ amount, date }) => ({ amount, at: date * 1000 }),
  );
  return fundHistory(points, payments, maxJump, now);
}
