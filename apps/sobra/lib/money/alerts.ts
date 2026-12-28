import type { SobraAlertKind } from "@repo/schemas/sobra";

import { daysBetween } from "./dates";
import { longDate, money } from "./format";
import type { Period } from "./periods";

export interface AlertDraft {
  /** One per situation: seeing it again updates it, never repeats it. */
  key: string;
  kind: SobraAlertKind;
  severity: 1 | 2;
  title: string;
  body: string;
  href: string;
}

export interface AlertInput {
  today: string;
  currency: string;
  period: Period;
  budgets: readonly {
    id: string;
    name: string;
    availableMinor: number;
    spentMinor: number;
    forecastMinor: number;
  }[];
  /** Unpaid bills, in their own currency. */
  bills: readonly {
    recurringId: string;
    name: string;
    date: string;
    amountMinor: number;
    currency: string;
  }[];
  /** Bills just paid, with what they usually cost. */
  paid: readonly {
    paymentId: string;
    recurringId: string;
    name: string;
    date: string;
    amountMinor: number;
    usualMinor: number;
    currency: string;
  }[];
  banks: readonly {
    id: string;
    bank: string;
    accessUntil: string | null;
    expired: boolean;
  }[];
  /** Told they may link a bank, and has not connected one yet. */
  bankReady: boolean;
  /** For the owner: people waiting to be let in at the bank provider. */
  requests: readonly {
    subject: string;
    name: string;
    email: string;
    askedAt: string;
  }[];
}

const NEAR = 0.8;
const FORECAST_OVER = 1.1;
const BILL_DAYS = 2;
const PRICE_RISE = 1.1;
const PAID_DAYS = 7;
const BANK_DAYS = 7;

/** Whole euros read best, until they would say "€0 over". */
const figure = (minor: number, currency: string) =>
  money(minor, currency, { cents: minor > 0 && minor < 100 });

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

function whenDue(today: string, date: string): string {
  const days = daysBetween(today, date);
  if (days === 0) return "today";
  return days === 1 ? "tomorrow" : `on ${longDate(date)}`;
}

/** Everything worth telling someone now. Derived whole, so it can be re-run. */
export function deriveAlerts(input: AlertInput): AlertDraft[] {
  const { today, currency, period } = input;
  const daysLeft = daysBetween(today, period.end);
  const length = daysBetween(period.start, period.end) + 1;
  const elapsed = length - daysLeft;
  const togo =
    daysLeft === 0
      ? "last day of the month"
      : `${plural(daysLeft, "day")} to go`;
  const drafts: AlertDraft[] = [];

  for (const budget of input.budgets) {
    const { availableMinor, spentMinor, forecastMinor } = budget;
    const href = `/budgets/${budget.id}`;
    const usage = `${money(spentMinor, currency)} of ${money(Math.max(0, availableMinor), currency)} spent, ${togo}`;
    if (spentMinor > availableMinor) {
      drafts.push({
        key: `budget:${budget.id}:${period.start}`,
        kind: "budget_over",
        severity: 2,
        title: `${budget.name} is ${figure(spentMinor - availableMinor, currency)} over`,
        body: usage,
        href,
      });
    } else if (
      // A budget its bills fill on purpose is full, not in trouble.
      forecastMinor > availableMinor &&
      spentMinor >= availableMinor * NEAR
    ) {
      drafts.push({
        key: `budget:${budget.id}:${period.start}`,
        kind: "budget_near",
        severity: 1,
        title: `${figure(availableMinor - spentMinor, currency)} left for ${budget.name}`,
        body: usage,
        href,
      });
    } else if (
      // Too early in the month, a forecast is mostly last month.
      elapsed * 3 >= length &&
      forecastMinor > availableMinor * FORECAST_OVER
    ) {
      drafts.push({
        key: `forecast:${budget.id}:${period.start}`,
        kind: "budget_forecast",
        severity: 1,
        title: `${budget.name} is heading ${figure(forecastMinor - availableMinor, currency)} over`,
        body: usage,
        href,
      });
    }
  }

  for (const bill of input.bills) {
    const days = daysBetween(today, bill.date);
    if (days < 0 || days > BILL_DAYS) continue;
    drafts.push({
      key: `bill:${bill.recurringId}:${bill.date}`,
      kind: "bill_due",
      severity: 1,
      title: `${bill.name}, ${money(bill.amountMinor, bill.currency, { cents: true })}`,
      body: `Due ${whenDue(today, bill.date)}`,
      href: "/budgets/bills",
    });
  }

  for (const bill of input.paid) {
    if (daysBetween(bill.date, today) > PAID_DAYS) continue;
    if (bill.amountMinor < bill.usualMinor * PRICE_RISE) continue;
    drafts.push({
      key: `price:${bill.paymentId}`,
      kind: "bill_changed",
      severity: 1,
      title: `${bill.name} went up`,
      body: `${money(bill.amountMinor, bill.currency, { cents: true })}, was ${money(bill.usualMinor, bill.currency, { cents: true })}`,
      href: "/budgets/bills",
    });
  }

  for (const bank of input.banks) {
    const key = `bank:${bank.id}:${bank.accessUntil ?? "none"}`;
    const days = bank.accessUntil ? daysBetween(today, bank.accessUntil) : null;
    if (bank.expired || (days !== null && days < 0)) {
      drafts.push({
        key,
        kind: "bank_expired",
        severity: 2,
        title: `${bank.bank} stopped updating`,
        body: "Renew access to keep it in sync",
        href: "/accounts",
      });
    } else if (days !== null && days <= BANK_DAYS && bank.accessUntil) {
      drafts.push({
        key,
        kind: "bank_expiring",
        severity: 1,
        title: `Renew ${bank.bank}`,
        body: `Access ends ${whenDue(today, bank.accessUntil)}`,
        href: "/accounts",
      });
    }
  }

  if (input.bankReady) {
    drafts.push({
      key: "access:ready",
      kind: "bank_ready",
      severity: 1,
      title: "You can connect your bank now",
      body: "Open Sobra on the web to carry on",
      href: "/accounts",
    });
  }
  for (const request of input.requests) {
    drafts.push({
      key: `access:${request.subject}:${request.askedAt}`,
      kind: "bank_request",
      severity: 1,
      title: `${request.name} wants to connect a bank`,
      body: `Share Sobra with ${request.email}`,
      href: "/settings",
    });
  }
  return drafts;
}
