import type { SobraCadence } from "@repo/schemas/sobra";

import { addDays, daysBetween } from "./dates";
import {
  type FoundRule,
  graceDays,
  matchOccurrences,
  median,
  type PaymentLike,
  usualAmount,
} from "./recurring";

/** Payments to or from one party that may be a bill or a salary. */
export interface Candidate {
  id: string;
  /** Oldest first. */
  payments: PaymentLike[];
}

export interface Verdict {
  name: string;
  cadence: SobraCadence;
  salary: boolean;
}

export interface DetectedRule extends FoundRule {
  salary: boolean;
}

const PERIOD_DAYS: Record<SobraCadence, number> = {
  weekly: 7,
  monthly: 30.4,
  quarterly: 91,
  yearly: 365,
};

/** Closer together than this is a habit: coffee, groceries, the metro. */
const HABIT_DAYS = 5;
/** Somebody paid once, longer ago than this, says nothing about next month. */
const ONCE_DAYS = 40;
const MOST = 120;

const gapOf = (payments: readonly PaymentLike[]) =>
  median(
    payments
      .slice(1)
      .map((payment, index) =>
        daysBetween(payments[index]?.date ?? payment.date, payment.date),
      ),
  );

/**
 * What is worth asking about. Looser than `findRecurring`, which only takes a
 * steady rhythm and price: a salary with overtime, or a subscription started
 * last week, needs somebody who knows what the name means.
 */
export function recurringCandidates(
  payments: readonly PaymentLike[],
  today: string,
): Candidate[] {
  const groups = Map.groupBy(
    payments.filter((payment) => payment.amountMinor !== 0),
    (payment) =>
      [
        payment.accountId,
        payment.shopKey,
        payment.currency,
        payment.amountMinor < 0 ? "out" : "in",
      ].join("\0"),
  );
  return [...groups.values()]
    .map((group) => group.toSorted((a, b) => a.date.localeCompare(b.date)))
    .filter((group) => {
      const last = group.at(-1);
      if (!last) return false;
      if (group.length === 1) return daysBetween(last.date, today) <= ONCE_DAYS;
      return gapOf(group) >= HABIT_DAYS;
    })
    .toSorted(
      (one, other) =>
        other.length - one.length ||
        (other.at(-1)?.date ?? "").localeCompare(one.at(-1)?.date ?? ""),
    )
    .slice(0, MOST)
    .map((group, index) => ({ id: `p${index}`, payments: group }));
}

/** The dates and amounts have the last word: null when they disagree. */
export function detectedRule(
  { payments }: Candidate,
  verdict: Verdict,
  today: string,
): DetectedRule | null {
  const first = payments[0];
  const last = payments.at(-1);
  if (!first || !last) return null;
  const period = PERIOD_DAYS[verdict.cadence];
  if (payments.length > 1) {
    const gap = gapOf(payments);
    if (gap < period * 0.65 || gap > period * 1.5) return null;
  }
  // Stopped: two beats missed.
  if (daysBetween(last.date, today) > period * 2) return null;
  const direction = first.amountMinor < 0 ? "out" : "in";
  const rule: DetectedRule = {
    accountId: first.accountId,
    shopKey: first.shopKey,
    name: (verdict.name.trim() || last.shop.trim()).slice(0, 60).trimEnd(),
    direction,
    amountMinor: usualAmount(
      payments.map((payment) => Math.abs(payment.amountMinor)),
    ),
    currency: first.currency,
    cadence: verdict.cadence,
    anchorDate: first.date,
    sure: false,
    salary:
      verdict.salary && direction === "in" && verdict.cadence === "monthly",
  };
  // The dates it would expect must be the dates it was paid on.
  const id = "detected";
  const kept = matchOccurrences({
    rules: [{ ...rule, id, endDate: null }],
    payments: payments.map((payment) => ({ ...payment, recurringId: id })),
    from: first.date,
    to: addDays(last.date, graceDays(verdict.cadence)),
  }).filter((slot) => slot.paid).length;
  return kept > payments.length / 2 || payments.length === 1 ? rule : null;
}
