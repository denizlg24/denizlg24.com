import type { FinanceRecurrence } from "@repo/schemas";
import type { SobraCadence } from "@repo/schemas/sobra";
import { recurringOccurrences } from "@repo/utils";

import { addMonths, daysBetween } from "./dates";
import { sameParty } from "./identity";

export interface Rule {
  accountId?: string | null;
  id: string;
  name: string;
  direction: "out" | "in";
  amountMinor: number;
  currency: string;
  cadence: SobraCadence;
  anchorDate: string;
  endDate: string | null;
  shopKey: string | null;
}

export interface PaymentLike {
  id: string;
  accountId: string;
  date: string;
  amountMinor: number;
  currency: string;
  shopKey: string;
  shop: string;
  /** The rule it settled when last looked at. */
  recurringId?: string | null;
}

/** How many times a year, for rolling bills up to one month. */
export const TIMES_A_YEAR: Record<SobraCadence, number> = {
  weekly: 52,
  monthly: 12,
  quarterly: 4,
  yearly: 1,
};

function recurrence(cadence: SobraCadence, anchor: string): FinanceRecurrence {
  const [, month = 1, day = 1] = anchor.split("-").map(Number);
  switch (cadence) {
    case "weekly":
      return {
        cadence: "weekly",
        interval: 1,
        weekday: new Date(`${anchor}T00:00:00Z`).getUTCDay(),
      };
    case "monthly":
      return { cadence: "monthly", interval: 1, dayOfMonth: day };
    case "quarterly":
      return { cadence: "monthly", interval: 3, dayOfMonth: day };
    case "yearly":
      return { cadence: "yearly", interval: 1, month, dayOfMonth: day };
  }
}

/** The dates a rule falls on within [from, to], both included. */
export function occurrences(
  rule: Pick<Rule, "cadence" | "anchorDate" | "endDate">,
  from: string,
  to: string,
): string[] {
  return recurringOccurrences(
    {
      anchorDate: rule.anchorDate,
      recurrence: recurrence(rule.cadence, rule.anchorDate),
      endDate: rule.endDate ?? undefined,
    },
    from,
    to,
  );
}

/** How far from its date a bill may still be paid, by cadence. */
const WINDOW: Record<SobraCadence, number> = {
  weekly: 2,
  monthly: 7,
  quarterly: 10,
  yearly: 15,
};

/** A price rise still pays the bill; twice the price is something else. */
const AMOUNT_SHARE = 0.35;

export interface Occurrence {
  rule: Rule;
  date: string;
  paid: PaymentLike | null;
}

function pays(rule: Rule, payment: PaymentLike): boolean {
  if (rule.accountId && rule.accountId !== payment.accountId) return false;
  if (payment.amountMinor < 0 !== (rule.direction === "out")) return false;
  if (payment.currency !== rule.currency) return false;
  // What a rule expects moves with its payments, and must not unpay them.
  const gap = Math.abs(Math.abs(payment.amountMinor) - rule.amountMinor);
  if (
    payment.recurringId !== rule.id &&
    gap > rule.amountMinor * AMOUNT_SHARE
  ) {
    return false;
  }
  // The amount alone never identifies a payee.
  return rule.shopKey
    ? sameParty(rule.shopKey, payment.shopKey)
    : sameParty(plainKey(rule.name), payment.shopKey);
}

const plainKey = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Each rule's dates in [from, to], with the payment that settled each one. */
export function matchOccurrences(input: {
  rules: readonly Rule[];
  payments: readonly PaymentLike[];
  from: string;
  to: string;
}): Occurrence[] {
  const slots = input.rules.flatMap((rule) =>
    occurrences(rule, input.from, input.to).map(
      (date): Occurrence => ({ rule, date, paid: null }),
    ),
  );
  const pairs = slots
    .flatMap((slot) =>
      input.payments
        .filter(
          (payment) =>
            Math.abs(daysBetween(slot.date, payment.date)) <=
              WINDOW[slot.rule.cadence] && pays(slot.rule, payment),
        )
        .map((payment) => ({
          slot,
          payment,
          amountGap: Math.abs(
            Math.abs(payment.amountMinor) - slot.rule.amountMinor,
          ),
          dayGap: Math.abs(daysBetween(slot.date, payment.date)),
        })),
    )
    .sort(
      (left, right) =>
        left.amountGap - right.amountGap || left.dayGap - right.dayGap,
    );
  const used = new Set<string>();
  for (const { slot, payment } of pairs) {
    if (slot.paid || used.has(payment.id)) continue;
    slot.paid = payment;
    used.add(payment.id);
  }
  return slots.sort((left, right) => left.date.localeCompare(right.date));
}

/** An unpaid bill is expected until this long after its date. */
export function graceDays(cadence: SobraCadence): number {
  return WINDOW[cadence];
}

export interface FoundRule {
  accountId: string;
  shopKey: string;
  name: string;
  direction: "out" | "in";
  amountMinor: number;
  currency: string;
  cadence: SobraCadence;
  anchorDate: string;
  /** Steady enough to count without asking. */
  sure: boolean;
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] ?? 0)
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}

const near = (value: number, other: number) =>
  Math.abs(value - other) <= other * 0.05;

/**
 * What to expect next, from what was paid before, oldest first. A price holds
 * or changes for good; an amount that differs every time, such as a salary
 * with overtime, is worth its average, without the month of a bonus.
 */
export function usualAmount(amounts: readonly number[]): number {
  const recent = amounts.slice(-6);
  const first = recent[0] ?? 0;
  const latest = recent.at(-1) ?? first;
  const changes = recent.flatMap((amount, index) =>
    index > 0 && !near(amount, recent[index - 1] ?? amount) ? [index] : [],
  );
  if (changes.length === 0) return latest;
  if (changes.length === 1 && recent.length > 2) {
    const oneOff =
      changes[0] === recent.length - 1 &&
      Math.abs(latest - first) > first * AMOUNT_SHARE;
    return oneOff ? (recent.at(-2) ?? latest) : latest;
  }
  const middle = median(recent);
  const ordinary = recent.filter(
    (amount) => Math.abs(amount - middle) <= middle * AMOUNT_SHARE,
  );
  if (ordinary.length === 0) return middle;
  return Math.round(
    ordinary.reduce((sum, amount) => sum + amount, 0) / ordinary.length,
  );
}

const RHYTHMS: {
  cadence: SobraCadence;
  days: [number, number];
  drift: number;
  least: number;
}[] = [
  { cadence: "weekly", days: [6, 8], drift: 2, least: 5 },
  { cadence: "monthly", days: [27, 34], drift: 6, least: 3 },
  { cadence: "quarterly", days: [85, 97], drift: 10, least: 3 },
  { cadence: "yearly", days: [355, 375], drift: 15, least: 2 },
];

/**
 * Payments to one party at a steady rhythm and a steady price. A shop visited
 * every week for a different amount is a habit, not a bill.
 */
export function findRecurring(
  payments: readonly PaymentLike[],
  today: string,
): FoundRule[] {
  const groups = Map.groupBy(payments, (payment) =>
    [
      payment.accountId,
      payment.shopKey,
      payment.currency,
      payment.amountMinor < 0 ? "out" : "in",
    ].join("\0"),
  );
  const found: FoundRule[] = [];
  for (const group of groups.values()) {
    const rows = [...group].sort((a, b) => a.date.localeCompare(b.date));
    const first = rows[0];
    const last = rows.at(-1);
    if (!first || !last || rows.length < 2) continue;
    const gaps = rows
      .slice(1)
      .map((row, index) =>
        daysBetween(rows[index]?.date ?? row.date, row.date),
      );
    const gap = median(gaps);
    const rhythm = RHYTHMS.find(
      ({ days: [least, most] }) => gap >= least && gap <= most,
    );
    if (!rhythm || rows.length < rhythm.least) continue;
    if (gaps.some((value) => Math.abs(value - gap) > rhythm.drift)) continue;
    // Stopped: two beats missed.
    if (daysBetween(last.date, today) > gap * 2) continue;
    const latest = Math.abs(last.amountMinor);
    const all = rows.map((row) => Math.abs(row.amountMinor));
    // A price rise is news about a steady bill, not proof against one.
    const earlier = all.slice(0, -1);
    const rose =
      earlier.length >= 3 &&
      earlier.every((amount) => amount === earlier[0]) &&
      Math.abs(latest - (earlier[0] ?? 0)) <= (earlier[0] ?? 0) * AMOUNT_SHARE;
    const amounts = rose ? earlier : all;
    const usual = median(amounts);
    const spread = Math.max(
      ...amounts.map((amount) => Math.abs(amount - usual) / usual),
    );
    const allowed = first.amountMinor > 0 ? 0.3 : 0.2;
    if (spread > allowed) continue;
    found.push({
      accountId: first.accountId,
      shopKey: first.shopKey,
      name: last.shop,
      direction: first.amountMinor < 0 ? "out" : "in",
      // The latest price is the one to expect next.
      amountMinor: latest,
      currency: first.currency,
      cadence: rhythm.cadence,
      anchorDate: first.date,
      sure:
        rhythm.cadence !== "weekly" && (spread <= 0.1 || first.amountMinor > 0),
    });
  }
  return found;
}

/** The first date strictly after `today`, or null once the rule has ended. */
export function nextDate(
  rule: Pick<Rule, "cadence" | "anchorDate" | "endDate">,
  today: string,
): string | null {
  return (
    occurrences(rule, today, addMonths(today, 13)).find(
      (date) => date > today,
    ) ?? null
  );
}
