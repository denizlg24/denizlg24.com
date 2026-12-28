import type { SobraCadence } from "@repo/schemas/sobra";

import { addDays, addMonths, daysBetween } from "./dates";
import {
  type FoundRule,
  graceDays,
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

const gapsOf = (payments: readonly PaymentLike[]) =>
  payments
    .slice(1)
    .map((payment, index) =>
      daysBetween(payments[index]?.date ?? payment.date, payment.date),
    );

const gapOf = (payments: readonly PaymentLike[]) => median(gapsOf(payments));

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

/** Two purchases a week apart are a coincidence, not a rhythm. */
const LEAST_FOLLOWED: Record<SobraCadence, number> = {
  weekly: 4,
  monthly: 2,
  quarterly: 2,
  yearly: 2,
};

/** The date `beats` before or after another, at a cadence. */
function beatFrom(date: string, cadence: SobraCadence, beats: number): string {
  switch (cadence) {
    case "weekly":
      return addDays(date, beats * 7);
    case "monthly":
      return addMonths(date, beats);
    case "quarterly":
      return addMonths(date, beats * 3);
    case "yearly":
      return addMonths(date, beats * 12);
  }
}

const closeTo = (one: PaymentLike, other: PaymentLike) =>
  Math.abs(one.amountMinor - other.amountMinor) <=
  Math.abs(one.amountMinor) * 0.35;

/** Evenly spaced, but faster than the cadence: every other one would fit. */
function runsFaster(
  payments: readonly PaymentLike[],
  cadence: SobraCadence,
): boolean {
  if (payments.length < 3) return false;
  const gap = gapOf(payments);
  return (
    gap < PERIOD_DAYS[cadence] * 0.65 &&
    gapsOf(payments).every((days) => Math.abs(days - gap) <= gap * 0.3)
  );
}

interface Calendar {
  /** The beat the first of them was paid on. */
  anchorDate: string;
  /** Oldest first. */
  followed: PaymentLike[];
  missed: number;
}

/** What follows the calendar that runs through one of the payments. */
function calendarThrough(
  start: PaymentLike,
  payments: readonly PaymentLike[],
  cadence: SobraCadence,
): Calendar & { alike: number; drift: number } {
  const first = payments[0]?.date ?? start.date;
  const last = payments.at(-1)?.date ?? start.date;
  const reach = graceDays(cadence);
  const period = PERIOD_DAYS[cadence];
  const back = Math.ceil((daysBetween(first, start.date) + reach) / period);
  const ahead = Math.ceil((daysBetween(start.date, last) + reach) / period);
  const beats: { date: string; paid: PaymentLike; index: number }[] = [];
  const used = new Set<string>();
  let drift = 0;
  for (let index = -back; index <= ahead; index++) {
    const date = beatFrom(start.date, cadence, index);
    const away = (payment: PaymentLike) =>
      Math.abs(daysBetween(date, payment.date));
    const alike = (payment: PaymentLike) => (closeTo(start, payment) ? 0 : 1);
    const paid = payments
      .filter((payment) => !used.has(payment.id) && away(payment) <= reach)
      .toSorted(
        (one, other) => alike(one) - alike(other) || away(one) - away(other),
      )[0];
    if (!paid) continue;
    used.add(paid.id);
    drift += away(paid);
    beats.push({ date, paid, index });
  }
  const span = (beats.at(-1)?.index ?? 0) - (beats[0]?.index ?? 0) + 1;
  return {
    anchorDate: beats[0]?.date ?? start.date,
    followed: beats.map((beat) => beat.paid),
    missed: span - beats.length,
    alike: beats.filter((beat) => closeTo(start, beat.paid)).length,
    drift,
  };
}

/** The calendar most payments keep to, whatever else was charged beside it. */
function bestCalendar(
  payments: readonly PaymentLike[],
  cadence: SobraCadence,
  today: string,
): Calendar | null {
  const [best] = payments
    .map((payment) => calendarThrough(payment, payments, cadence))
    .filter(
      ({ followed, missed }) =>
        missed * 2 <= followed.length - 1 &&
        // Stopped: two beats missed.
        daysBetween(followed.at(-1)?.date ?? "", today) <=
          PERIOD_DAYS[cadence] * 2,
    )
    .toSorted(
      (one, other) =>
        other.followed.length - one.followed.length ||
        other.alike - one.alike ||
        one.drift - other.drift,
    );
  return best ?? null;
}

/** The cadence every payment keeps to, when none is missing or beside it. */
export function steadyBeat(
  payments: readonly PaymentLike[],
  today: string,
): SobraCadence | null {
  if (payments.length < 2) return null;
  const sorted = payments.toSorted((a, b) => a.date.localeCompare(b.date));
  const cadences: SobraCadence[] = ["weekly", "monthly", "quarterly", "yearly"];
  return (
    cadences.find((cadence) => {
      const calendar = bestCalendar(sorted, cadence, today);
      return (
        calendar?.missed === 0 &&
        calendar.followed.length === sorted.length &&
        sorted.length >= LEAST_FOLLOWED[cadence]
      );
    }) ?? null
  );
}

/** The dates and amounts have the last word: null when they disagree. */
export function detectedRule(
  { payments }: Candidate,
  verdict: Verdict,
  today: string,
): DetectedRule | null {
  const calendar = bestCalendar(payments, verdict.cadence, today);
  const last = calendar?.followed.at(-1);
  if (!calendar || !last) return null;
  const { followed, anchorDate } = calendar;
  if (followed.length <= payments.length / 2) return null;
  // Charges at another price are something else, however evenly they fall.
  const sameThing = payments.some(
    (payment) => !followed.includes(payment) && closeTo(last, payment),
  );
  if (sameThing && runsFaster(payments, verdict.cadence)) return null;
  if (
    payments.length > 1 &&
    followed.length < LEAST_FOLLOWED[verdict.cadence]
  ) {
    return null;
  }
  const direction = last.amountMinor < 0 ? "out" : "in";
  return {
    accountId: last.accountId,
    shopKey: last.shopKey,
    name: (verdict.name.trim() || last.shop.trim()).slice(0, 60).trimEnd(),
    direction,
    amountMinor: usualAmount(
      followed.map((payment) => Math.abs(payment.amountMinor)),
    ),
    currency: last.currency,
    cadence: verdict.cadence,
    anchorDate,
    sure: false,
    salary:
      verdict.salary && direction === "in" && verdict.cadence === "monthly",
  };
}
