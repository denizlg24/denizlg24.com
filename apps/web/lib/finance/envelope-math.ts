import type {
  FinanceEnvelope,
  FinanceEnvelopePeriod,
  FinanceEnvelopeStatus,
  FinanceLedgerEntry,
} from "@repo/schemas";
import {
  commonDescriptorTokens,
  descriptorTokens,
  sharesIdentity,
} from "./core";

/**
 * Pure budgeting arithmetic: the period grid, which ledger rows an envelope
 * claims, and what that adds up to. Nothing here touches Mongo, so the whole
 * model is testable against a literal ledger.
 *
 * Money is minor units in the envelope's currency; callers convert before
 * calling. An expense is a negative ledger amount, so envelope spend is the
 * *negated* sum — refunds in the same category net against it, because a
 * returned purchase did not cost anything and charging it to the plan twice
 * (once as spend, never as credit) would slowly poison every limit.
 */

const DAY_MS = 86_400_000;

export interface PeriodBounds {
  /** Inclusive ISO date. */
  start: string;
  /** Inclusive ISO date. */
  end: string;
}

function dayIndex(date: string) {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

function dayKey(index: number) {
  return new Date(index * DAY_MS).toISOString().slice(0, 10);
}

export function shiftDays(date: string, offset: number) {
  return dayKey(dayIndex(date) + offset);
}

export function daysBetween(from: string, to: string) {
  return dayIndex(to) - dayIndex(from);
}

function ymd(date: string) {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

function makeDate(year: number, month: number, day: number) {
  // Normalizes overflow (month 13 → next January) through the Date constructor
  // rather than by hand, then reads it back as a plain ISO day.
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

function monthsPerPeriod(period: FinanceEnvelopePeriod) {
  if (period === "monthly") return 1;
  if (period === "quarterly") return 3;
  if (period === "yearly") return 12;
  return 0;
}

/** Two salary rows closer than this are one payday (a correction, a bonus). */
const PAYDAY_MIN_GAP_DAYS = 10;

function shiftMonths(date: string, months: number) {
  const { year, month, day } = ymd(date);
  const ordinal = year * 12 + (month - 1) + months;
  const target = { year: Math.floor(ordinal / 12), month: (ordinal % 12) + 1 };
  const lastDay = new Date(Date.UTC(target.year, target.month, 0)).getUTCDate();
  return makeDate(target.year, target.month, Math.min(day, lastDay));
}

/**
 * The days the salary landed, then the days it is expected to.
 *
 * A payday is a bank row the salary rule matched or that carries its
 * fingerprint, so a salary the reconciler refused (early, or further off the
 * estimate than the tolerance) still starts a cycle. After the last real one
 * come the rule's own expected occurrences. Sorted, one date per payday.
 */
export function salaryPaydays(input: {
  rows: FinanceLedgerEntry[];
  ruleIds: ReadonlySet<string>;
  fingerprints: ReadonlySet<string>;
}): string[] {
  const projections = input.rows.filter(
    (row) =>
      row.origin === "projected" &&
      row.recurringRuleId !== undefined &&
      input.ruleIds.has(row.recurringRuleId),
  );
  const linked = new Set(
    projections.flatMap((row) =>
      row.linkedLedgerId ? [row.linkedLedgerId] : [],
    ),
  );
  const actual = input.rows
    .filter(
      (row) =>
        row.origin === "bank" &&
        row.state !== "void" &&
        row.amountMinor > 0 &&
        (linked.has(row.id) ||
          (row.merchantFingerprint !== undefined &&
            input.fingerprints.has(row.merchantFingerprint))),
    )
    .map((row) => row.effectiveDate);
  const lastActual = actual.reduce(
    (latest, date) => (date > latest ? date : latest),
    "",
  );
  const expected = projections
    .filter(
      (row) =>
        row.state === "expected" &&
        (!lastActual ||
          daysBetween(lastActual, row.effectiveDate) >= PAYDAY_MIN_GAP_DAYS),
    )
    .map((row) => row.effectiveDate);

  const paydays: string[] = [];
  for (const date of [...actual, ...expected].sort()) {
    const previous = paydays.at(-1);
    if (previous && daysBetween(previous, date) < PAYDAY_MIN_GAP_DAYS) continue;
    paydays.push(date);
  }
  return paydays;
}

/**
 * The pay cycle containing `date`: from a payday to the day before the next.
 * Outside the known paydays the cycle repeats monthly from the nearest one.
 */
export function payCycleBounds(
  paydays: readonly string[],
  date: string,
): PeriodBounds {
  const first = paydays[0];
  const last = paydays.at(-1);
  if (!first || !last) throw new Error("payCycleBounds needs a payday");
  const known = paydays.findLast((payday) => payday <= date);
  if (!known) {
    let months = -1;
    while (shiftMonths(first, months) > date) months -= 1;
    return {
      start: shiftMonths(first, months),
      end: shiftDays(shiftMonths(first, months + 1), -1),
    };
  }
  let start = known;
  let next = paydays.find((payday) => payday > start);
  if (!next) {
    let months = 1;
    next = shiftMonths(last, months);
    while (next <= start) next = shiftMonths(last, ++months);
    while (next <= date) {
      start = next;
      next = shiftMonths(last, ++months);
    }
  }
  return { start, end: shiftDays(next, -1) };
}

export interface PeriodGrid {
  period: FinanceEnvelopePeriod;
  startDay: number;
  anchorDate: string;
  /** Salary paydays; when present a monthly period is the pay cycle. */
  paydays?: readonly string[];
}

/**
 * The period containing `date`.
 *
 * A weekly grid runs Monday to Sunday. A monthly grid is the pay cycle — it
 * resets the day the salary lands, whatever day that is — whenever paydays are
 * known. Without them, and for quarterly and yearly grids, months start on
 * `startDay` (capped at 28 upstream so every month has it). A quarterly or
 * yearly grid is anchored to `anchorDate` so "every 3 months from March" does
 * not silently become the calendar quarter.
 */
export function periodBounds(
  input: PeriodGrid & { date: string },
): PeriodBounds {
  if (input.period === "monthly" && input.paydays?.length) {
    return payCycleBounds(input.paydays, input.date);
  }
  if (input.period === "weekly") {
    const weekday = new Date(`${input.date}T00:00:00Z`).getUTCDay();
    // getUTCDay is Sunday-0; shift so Monday is the first day.
    const offset = (weekday + 6) % 7;
    const start = shiftDays(input.date, -offset);
    return { start, end: shiftDays(start, 6) };
  }

  const step = monthsPerPeriod(input.period);
  const anchor = ymd(input.anchorDate);
  const current = ymd(input.date);
  // Month ordinal since year zero, so period alignment is one modulo rather
  // than a loop over calendar months.
  const anchorOrdinal = anchor.year * 12 + (anchor.month - 1);
  let ordinal = current.year * 12 + (current.month - 1);
  if (current.day < input.startDay) ordinal -= 1;
  const stepsFromAnchor = Math.floor((ordinal - anchorOrdinal) / step);
  const startOrdinal = anchorOrdinal + stepsFromAnchor * step;
  const start = makeDate(
    Math.floor(startOrdinal / 12),
    (startOrdinal % 12) + 1,
    input.startDay,
  );
  const nextOrdinal = startOrdinal + step;
  const next = makeDate(
    Math.floor(nextOrdinal / 12),
    (nextOrdinal % 12) + 1,
    input.startDay,
  );
  return { start, end: shiftDays(next, -1) };
}

export function previousPeriod(
  bounds: PeriodBounds,
  grid: PeriodGrid,
): PeriodBounds {
  return periodBounds({ ...grid, date: shiftDays(bounds.start, -1) });
}

export function nextPeriod(
  bounds: PeriodBounds,
  grid: PeriodGrid,
): PeriodBounds {
  return periodBounds({ ...grid, date: shiftDays(bounds.end, 1) });
}

/** How many whole periods separate two dates, floored at zero. */
export function periodsBetween(
  input: PeriodGrid & { from: string; to: string },
) {
  if (input.to <= input.from) return 0;
  if (input.period === "monthly" && input.paydays?.length) {
    // Cycles that begin after `from` and by `to`: each is one more payday,
    // which is what a "per period" contribution is funded from.
    let count = 0;
    let cycle = payCycleBounds(input.paydays, input.from);
    for (;;) {
      cycle = payCycleBounds(input.paydays, shiftDays(cycle.end, 1));
      if (cycle.start > input.to) return count;
      count += 1;
    }
  }
  if (input.period === "weekly") {
    return Math.max(0, Math.floor(daysBetween(input.from, input.to) / 7));
  }
  const step = monthsPerPeriod(input.period);
  const from = ymd(input.from);
  const to = ymd(input.to);
  const months =
    (to.year - from.year) * 12 +
    (to.month - from.month) -
    (to.day < from.day ? 1 : 0);
  return Math.max(0, Math.floor(months / step));
}

export function describePeriod(period: FinanceEnvelopePeriod) {
  if (period === "weekly") return "week";
  if (period === "monthly") return "month";
  if (period === "quarterly") return "quarter";
  return "year";
}

/** Periods in a year, used to express a cap as a monthly-equivalent figure. */
export function periodsPerYear(period: FinanceEnvelopePeriod) {
  if (period === "weekly") return 52;
  if (period === "monthly") return 12;
  if (period === "quarterly") return 4;
  return 1;
}

export function monthlyEquivalentMinor(
  amountMinor: number,
  period: FinanceEnvelopePeriod,
) {
  return Math.round((amountMinor * periodsPerYear(period)) / 12);
}

export type EnvelopeMatcher = Pick<
  FinanceEnvelope,
  "categories" | "includeUncategorized" | "accountId"
>;

export function envelopeClaimsRow(
  envelope: EnvelopeMatcher,
  row: FinanceLedgerEntry,
) {
  if (envelope.accountId && row.accountId !== envelope.accountId) return false;
  if (!row.category) return envelope.includeUncategorized;
  return envelope.categories.includes(row.category);
}

/**
 * Rows that count against a plan.
 *
 * Transfers between own accounts are not spending, projected rows are not yet
 * real (they are counted separately as commitments), a pending bank row may
 * still be restated by the bank, and a void row never happened. This mirrors
 * `deduplicateLinkedLedger` being applied upstream, which is what stops a
 * manual entry and the bank row it matched being counted twice.
 */
export function isCountableSpendRow(row: FinanceLedgerEntry) {
  if (row.transferId) return false;
  if (row.state === "void") return false;
  if (row.origin === "projected") return false;
  if (row.origin === "bank" && row.state === "pending") return false;
  return true;
}

/**
 * What the recurring rules say about the ledger, which no single row carries.
 *
 * A projection is created without a category, so an envelope claiming by
 * category never saw a rule's upcoming charge as committed. It inherits the
 * category of the latest bank row its rule matched. And the bank half of a
 * match loses its projection in deduplication, so `recurringRowIds` is the only
 * record that a charge was the rule paying out rather than discretionary spend
 * — the difference between "transport card paid on the 13th" and "spending
 * twice the limit by month end".
 *
 * Income that pays a rule (and a prepayment lump) loses its category here:
 * the categorizer files a parent's rent transfer under "Health" as readily as
 * anything, and an envelope then reads it as a refund that cancels real spend.
 * Income totals do not read the category, so nothing else changes.
 */
export function annotateRecurringLedger(
  rows: FinanceLedgerEntry[],
  prepaid: ReadonlyMap<string, string> = new Map(),
): {
  rows: FinanceLedgerEntry[];
  recurringRowIds: Set<string>;
} {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const recurringRowIds = new Set<string>(prepaid.values());
  const ruleCategory = new Map<string, { date: string; category: string }>();
  for (const row of rows) {
    if (row.origin !== "projected" || !row.recurringRuleId) continue;
    if (row.state !== "linked" || !row.linkedLedgerId) continue;
    const paid = byId.get(row.linkedLedgerId);
    if (!paid) continue;
    recurringRowIds.add(paid.id);
    if (!paid.category || paid.amountMinor > 0) continue;
    const latest = ruleCategory.get(row.recurringRuleId);
    if (!latest || paid.effectiveDate > latest.date) {
      ruleCategory.set(row.recurringRuleId, {
        date: paid.effectiveDate,
        category: paid.category,
      });
    }
  }
  return {
    recurringRowIds,
    rows: rows.map((row) => {
      if (row.origin !== "projected") {
        return recurringRowIds.has(row.id) &&
          row.amountMinor > 0 &&
          row.category
          ? { ...row, category: undefined }
          : row;
      }
      if (row.category || !row.recurringRuleId || row.amountMinor > 0) {
        return row;
      }
      const inherited = ruleCategory.get(row.recurringRuleId);
      return inherited ? { ...row, category: inherited.category } : row;
    }),
  };
}

const PREPAID_TOLERANCE = 0.03;
const MAX_PREPAID_OCCURRENCES = 12;

/**
 * Occurrences of a rule already paid by one lump: three months' rent sent in
 * one transfer, a year of a subscription bought at once.
 *
 * A lump is an unmatched bank row on the rule's account, in its currency and
 * direction, from a counterparty that shares a distinctive word with the
 * rule's name or with anything the rule matched before, for k × the rule's
 * amount (k ≥ 2, within 3%). It covers the k open occurrences whose window
 * had not closed when it arrived, earliest first. Matching is one-to-one, so
 * this cannot be a link; it is derived on every read instead, which also lets
 * a lump cover an occurrence materialized after it landed.
 *
 * Compared in each row's own currency, before conversion.
 *
 * @returns projection id → the bank row that paid it
 */
export function prepaidCoverage(rows: FinanceLedgerEntry[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const bankRows = rows.filter((row) => row.origin === "bank");
  const common = commonDescriptorTokens(
    bankRows.map((row) => row.normalizedDescriptor),
  );

  const occurrencesByRule = new Map<string, FinanceLedgerEntry[]>();
  for (const row of rows) {
    if (row.origin !== "projected" || !row.recurringRuleId) continue;
    if (row.state === "void") continue;
    const list = occurrencesByRule.get(row.recurringRuleId) ?? [];
    list.push(row);
    occurrencesByRule.set(row.recurringRuleId, list);
  }

  const covered = new Map<string, string>();
  const spent = new Set<string>();
  for (const occurrences of occurrencesByRule.values()) {
    occurrences.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    const latest = occurrences[occurrences.length - 1];
    if (!latest || latest.amountMinor === 0) continue;
    const amount = Math.abs(latest.amountMinor);
    const tokens = new Set(descriptorTokens(latest.normalizedDescriptor));
    for (const occurrence of occurrences) {
      const paid = occurrence.linkedLedgerId
        ? byId.get(occurrence.linkedLedgerId)
        : undefined;
      if (!paid) continue;
      for (const token of descriptorTokens(paid.normalizedDescriptor)) {
        tokens.add(token);
      }
    }

    const lumps = bankRows
      .filter((row) => {
        if (row.state !== "booked" || row.linkedLedgerId || row.transferId) {
          return false;
        }
        if (spent.has(row.id)) return false;
        if (row.accountId !== latest.accountId) return false;
        if (row.currency !== latest.currency) return false;
        if (Math.sign(row.amountMinor) !== Math.sign(latest.amountMinor)) {
          return false;
        }
        return sharesIdentity(tokens, row.normalizedDescriptor, common);
      })
      .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));

    for (const lump of lumps) {
      const value = Math.abs(lump.amountMinor);
      const times = Math.round(value / amount);
      if (times < 2 || times > MAX_PREPAID_OCCURRENCES) continue;
      if (
        Math.abs(value - times * amount) >
        times * amount * PREPAID_TOLERANCE
      ) {
        continue;
      }
      const open = occurrences.filter(
        (occurrence) =>
          (occurrence.state === "expected" || occurrence.state === "missed") &&
          occurrence.origin === "projected" &&
          occurrence.expectedWindowEnd >= lump.effectiveDate &&
          !covered.has(occurrence.id),
      );
      if (open.length === 0) continue;
      spent.add(lump.id);
      for (const occurrence of open.slice(0, times)) {
        covered.set(occurrence.id, lump.id);
      }
    }
  }
  return covered;
}

const REVERSAL_WINDOW_DAYS = 7;

/**
 * Bank rows cancelled by an equal and opposite row on the same account within
 * a week: a benefit paid and repaid the next day, a charge reversed.
 *
 * Categories rarely agree across the pair (the payout is "Education", the
 * repayment "Financial Services"), so per-category netting never sees it and
 * one side reads as spend and the other as income. Compared in the row's own
 * currency, before conversion, where equal really means equal.
 */
export function reversalPairIds(rows: FinanceLedgerEntry[]) {
  const candidates = rows.filter(
    (row) =>
      row.origin === "bank" &&
      row.state === "booked" &&
      !row.transferId &&
      !row.linkedLedgerId &&
      row.amountMinor !== 0,
  );
  const paired = new Set<string>();
  const outflows = candidates
    .filter((row) => row.amountMinor < 0)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  for (const out of outflows) {
    let best: FinanceLedgerEntry | undefined;
    let bestGap = Number.POSITIVE_INFINITY;
    for (const inflow of candidates) {
      if (inflow.amountMinor !== -out.amountMinor) continue;
      if (inflow.accountId !== out.accountId) continue;
      if (inflow.currency !== out.currency) continue;
      if (paired.has(inflow.id)) continue;
      const gap = Math.abs(
        daysBetween(out.effectiveDate, inflow.effectiveDate),
      );
      if (gap > REVERSAL_WINDOW_DAYS || gap >= bestGap) continue;
      best = inflow;
      bestGap = gap;
    }
    if (best) {
      paired.add(out.id);
      paired.add(best.id);
    }
  }
  return paired;
}

/** Future spend already known about: an expected row inside the period. */
export function isCommittedRow(row: FinanceLedgerEntry, asOfDate: string) {
  return (
    row.origin === "projected" &&
    row.state === "expected" &&
    row.effectiveDate > asOfDate &&
    row.amountMinor < 0
  );
}

interface PeriodSpend {
  spentMinor: number;
  refundedMinor: number;
  entryCount: number;
}

function spendInWindow(
  envelope: EnvelopeMatcher,
  ledger: FinanceLedgerEntry[],
  bounds: PeriodBounds,
): PeriodSpend {
  let charged = 0;
  let refunded = 0;
  let entryCount = 0;
  for (const row of ledger) {
    if (row.effectiveDate < bounds.start || row.effectiveDate > bounds.end) {
      continue;
    }
    if (!isCountableSpendRow(row)) continue;
    if (!envelopeClaimsRow(envelope, row)) continue;
    entryCount += 1;
    if (row.amountMinor < 0) charged += -row.amountMinor;
    else refunded += row.amountMinor;
  }
  return {
    spentMinor: charged - refunded,
    refundedMinor: refunded,
    entryCount,
  };
}

/**
 * Balance carried into `bounds` from earlier periods.
 *
 * Recomputed from the ledger rather than stored, because a bank row that lands
 * late (or a recategorization) changes what an earlier period actually spent,
 * and a stored balance would keep asserting the old answer forever. The
 * walk-back is bounded by `startDate` and by `MAX_ROLLOVER_PERIODS` so the cost
 * cannot grow without limit on a long-lived envelope.
 */
const MAX_ROLLOVER_PERIODS = 24;

type RolloverEnvelope = Pick<
  FinanceEnvelope,
  | "categories"
  | "includeUncategorized"
  | "accountId"
  | "rollover"
  | "limitMinor"
  | "period"
  | "periodStartDay"
  | "startDate"
>;

/** One period of the walk-back, in the order it was actually lived. */
export interface RolloverPeriod {
  periodStart: string;
  periodEnd: string;
  limitMinor: number;
  spentMinor: number;
  /** Balance brought into this period from the one before it. */
  carryInMinor: number;
  /** limit + carryIn − spent, before the `surplus` floor is applied. */
  remainingMinor: number;
  /** What actually carried forward — floored at zero under `surplus`. */
  carryOutMinor: number;
}

/**
 * The per-period history behind `carryInMinor`.
 *
 * The carry is a single number derived from a walk over earlier periods, and
 * that number alone cannot be checked or argued with. This returns the walk
 * itself so a page can show where the balance came from; `carryInMinor` is the
 * last `carryOutMinor` of the same list, so the two cannot disagree.
 */
export function envelopeGrid(
  envelope: Pick<FinanceEnvelope, "period" | "periodStartDay" | "startDate">,
  paydays?: readonly string[],
): PeriodGrid {
  return {
    period: envelope.period,
    startDay: envelope.periodStartDay,
    anchorDate: envelope.startDate,
    paydays,
  };
}

export function rolloverWalkBack(input: {
  envelope: RolloverEnvelope;
  ledger: FinanceLedgerEntry[];
  bounds: PeriodBounds;
  paydays?: readonly string[];
}): RolloverPeriod[] {
  const { envelope } = input;
  if (envelope.rollover === "none") return [];

  const grid = envelopeGrid(envelope, input.paydays);
  const history: PeriodBounds[] = [];
  let cursor = previousPeriod(input.bounds, grid);
  while (
    history.length < MAX_ROLLOVER_PERIODS &&
    cursor.end >= envelope.startDate
  ) {
    history.push(cursor);
    const earlier = previousPeriod(cursor, grid);
    if (earlier.start === cursor.start) break;
    cursor = earlier;
  }

  const walk: RolloverPeriod[] = [];
  let carry = 0;
  // Oldest first: each period's leftover is the next one's starting balance.
  for (const period of history.reverse()) {
    const { spentMinor } = spendInWindow(envelope, input.ledger, period);
    const remaining = envelope.limitMinor + carry - spentMinor;
    // `surplus` refuses to carry a deficit, so an overspent month is absorbed
    // there and then instead of quietly shrinking every month that follows.
    const carryOut =
      envelope.rollover === "both" ? remaining : Math.max(0, remaining);
    walk.push({
      periodStart: period.start,
      periodEnd: period.end,
      limitMinor: envelope.limitMinor,
      spentMinor,
      carryInMinor: carry,
      remainingMinor: remaining,
      carryOutMinor: carryOut,
    });
    carry = carryOut;
  }
  return walk;
}

export function carryInMinor(input: {
  envelope: RolloverEnvelope;
  ledger: FinanceLedgerEntry[];
  bounds: PeriodBounds;
  paydays?: readonly string[];
}) {
  const walk = rolloverWalkBack(input);
  return walk.length ? walk[walk.length - 1].carryOutMinor : 0;
}

function contributionTotal(
  envelope: Pick<FinanceEnvelope, "contributions">,
  onOrBefore: string,
) {
  return envelope.contributions.reduce(
    (total, contribution) =>
      contribution.date <= onOrBefore
        ? total + contribution.amountMinor
        : total,
    0,
  );
}

const MIN_ENTRIES_FOR_RUN_RATE = 3;

export function computeEnvelopeStatus(input: {
  envelope: FinanceEnvelope;
  ledger: FinanceLedgerEntry[];
  asOfDate: string;
  /** Rows that paid a recurring rule, from `annotateRecurringLedger`. */
  recurringRowIds?: ReadonlySet<string>;
  paydays?: readonly string[];
}): FinanceEnvelopeStatus {
  const { envelope, ledger, asOfDate } = input;
  const grid = envelopeGrid(envelope, input.paydays);
  const bounds = periodBounds({ ...grid, date: asOfDate });
  const { spentMinor, refundedMinor, entryCount } = spendInWindow(
    envelope,
    ledger,
    bounds,
  );
  let recurringSpentMinor = 0;
  let recurringEntryCount = 0;
  if (input.recurringRowIds?.size) {
    for (const row of ledger) {
      if (!input.recurringRowIds.has(row.id)) continue;
      if (row.effectiveDate < bounds.start || row.effectiveDate > bounds.end) {
        continue;
      }
      if (!isCountableSpendRow(row) || !envelopeClaimsRow(envelope, row)) {
        continue;
      }
      recurringSpentMinor += -row.amountMinor;
      recurringEntryCount += 1;
    }
  }

  let committedMinor = 0;
  for (const row of ledger) {
    if (row.effectiveDate < bounds.start || row.effectiveDate > bounds.end) {
      continue;
    }
    if (!isCommittedRow(row, asOfDate)) continue;
    if (!envelopeClaimsRow(envelope, row)) continue;
    committedMinor += -row.amountMinor;
  }

  const periodDays = daysBetween(bounds.start, bounds.end) + 1;
  const elapsedDays = Math.min(
    periodDays,
    Math.max(0, daysBetween(bounds.start, asOfDate) + 1),
  );
  const elapsedFraction = periodDays > 0 ? elapsedDays / periodDays : 1;
  const daysRemaining = Math.max(0, periodDays - elapsedDays);
  // Only variable spend has a pace. A rule's charge lands once whatever the
  // day, so extrapolating it doubled every subscription paid early in the
  // month; it is counted as it stands, and upcoming ones as commitments.
  const fixedMinor = Math.max(0, recurringSpentMinor) + committedMinor;
  const variableSpentMinor = spentMinor - recurringSpentMinor;
  const variableLimitMinor = envelope.limitMinor - fixedMinor;
  // A flat burn is the only pace assumption that needs no history; comparing
  // against it is what turns "spent 190" into "spending 27% too fast".
  const paceRatio =
    elapsedFraction > 0 && variableLimitMinor > 0
      ? variableSpentMinor / (variableLimitMinor * elapsedFraction)
      : null;
  // One or two purchases are not a rate: a single €48 buy on the 5th says
  // nothing about the 25th.
  const extrapolate =
    entryCount - recurringEntryCount >= MIN_ENTRIES_FOR_RUN_RATE;
  const runRate =
    extrapolate && elapsedDays > 0
      ? Math.max(0, variableSpentMinor) / elapsedDays
      : 0;
  const projectedMinor = Math.max(
    0,
    Math.round(spentMinor + committedMinor + runRate * daysRemaining),
  );

  if (envelope.kind === "sinking") {
    const contributedMinor = contributionTotal(envelope, asOfDate);
    // Spend against a sinking fund draws it down: buying the flight is what
    // the fund was for. Refunds net back in through `spentMinor`.
    const spentSinceStart = spendInWindow(envelope, ledger, {
      start: envelope.startDate,
      end: asOfDate,
    }).spentMinor;
    const savedMinor = contributedMinor - spentSinceStart;
    const outstanding = Math.max(0, envelope.limitMinor - savedMinor);
    const periodsRemaining = envelope.targetDate
      ? periodsBetween({
          ...grid,
          from: asOfDate,
          to: envelope.targetDate,
        })
      : 0;
    // With no periods left the whole shortfall is due now, not divided by zero.
    const requiredPerPeriodMinor =
      outstanding === 0
        ? 0
        : periodsRemaining > 0
          ? Math.ceil(outstanding / periodsRemaining)
          : outstanding;
    const contributedThisPeriod = envelope.contributions.reduce(
      (total, contribution) =>
        contribution.date >= bounds.start && contribution.date <= bounds.end
          ? total + contribution.amountMinor
          : total,
      0,
    );

    return {
      envelopeId: envelope.id,
      name: envelope.name,
      kind: "sinking",
      currency: envelope.currency,
      period: envelope.period,
      periodStart: bounds.start,
      periodEnd: bounds.end,
      limitMinor: envelope.limitMinor,
      carryInMinor: 0,
      spentMinor,
      refundedMinor,
      committedMinor,
      availableMinor: savedMinor,
      projectedMinor,
      elapsedFraction,
      paceRatio: null,
      entryCount,
      savedMinor,
      contributedMinor,
      requiredPerPeriodMinor,
      periodsRemaining,
      onTrack: contributedThisPeriod >= requiredPerPeriodMinor,
    };
  }

  const carry = carryInMinor({
    envelope,
    ledger,
    bounds,
    paydays: input.paydays,
  });
  return {
    envelopeId: envelope.id,
    name: envelope.name,
    kind: "capped",
    currency: envelope.currency,
    period: envelope.period,
    periodStart: bounds.start,
    periodEnd: bounds.end,
    limitMinor: envelope.limitMinor,
    carryInMinor: carry,
    spentMinor,
    refundedMinor,
    committedMinor,
    fixedMinor,
    availableMinor: envelope.limitMinor + carry - spentMinor - committedMinor,
    projectedMinor,
    elapsedFraction,
    paceRatio,
    entryCount,
  };
}

/**
 * Spend this period that no envelope claims, grouped by category.
 *
 * This is the residual the envelope model deliberately allows: the plan does
 * not have to cover every euro, so what it misses has to stay visible or the
 * totals read as if the budget were being kept when it is not.
 */
export function unbudgetedSpend(input: {
  envelopes: EnvelopeMatcher[];
  ledger: FinanceLedgerEntry[];
  bounds: PeriodBounds;
}) {
  const totals = new Map<string | null, { spent: number; count: number }>();
  for (const row of input.ledger) {
    if (row.effectiveDate < input.bounds.start) continue;
    if (row.effectiveDate > input.bounds.end) continue;
    if (!isCountableSpendRow(row)) continue;
    if (input.envelopes.some((envelope) => envelopeClaimsRow(envelope, row))) {
      continue;
    }
    const key = row.category ?? null;
    const existing = totals.get(key) ?? { spent: 0, count: 0 };
    // Refunds net against the category, matching how an envelope counts them.
    existing.spent += -row.amountMinor;
    if (row.amountMinor < 0) existing.count += 1;
    totals.set(key, existing);
  }
  return [...totals]
    .filter(([, value]) => value.spent > 0)
    .map(([category, value]) => ({
      category,
      spentMinor: value.spent,
      entryCount: value.count,
    }))
    .sort((a, b) => b.spentMinor - a.spentMinor);
}

export function incomeInWindow(
  ledger: FinanceLedgerEntry[],
  bounds: PeriodBounds,
) {
  let total = 0;
  for (const row of ledger) {
    if (row.effectiveDate < bounds.start || row.effectiveDate > bounds.end) {
      continue;
    }
    if (!isCountableSpendRow(row)) continue;
    if (row.amountMinor > 0) total += row.amountMinor;
  }
  return total;
}
