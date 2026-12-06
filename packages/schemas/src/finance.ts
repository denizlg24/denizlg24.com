import { z } from "zod";

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const financeCurrencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, "Expected an ISO 4217 currency code");
export type FinanceCurrency = z.infer<typeof financeCurrencySchema>;

export const financeMoneySchema = z.object({
  amountMinor: z.number().int(),
  currency: financeCurrencySchema,
});
export type FinanceMoney = z.infer<typeof financeMoneySchema>;

export const financeInstitutionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  country: z.string().regex(/^[A-Z]{2}$/),
  logoUrl: z.url().optional(),
});
export type FinanceInstitution = z.infer<typeof financeInstitutionSchema>;

export const financeConnectionStatusSchema = z.enum([
  "active",
  "pending",
  "reconnect_required",
  "disconnected",
]);
export type FinanceConnectionStatus = z.infer<
  typeof financeConnectionStatusSchema
>;

export const financeConnectionStateSchema = z.object({
  status: financeConnectionStatusSchema,
  accessValidUntil: isoDateTimeSchema.optional(),
});
export type FinanceConnectionState = z.infer<
  typeof financeConnectionStateSchema
>;

export const financeProviderAccountSchema = z.object({
  accountRef: z.string().min(1),
  providerSessionRef: z.string().min(1).optional(),
  identificationHash: z.string().min(1),
  institutionId: z.string().min(1),
  institutionName: z.string().min(1),
  displayName: z.string().min(1),
  currency: financeCurrencySchema,
});
export type FinanceProviderAccount = z.infer<
  typeof financeProviderAccountSchema
>;

export const financeProviderBalanceSchema = financeMoneySchema.extend({
  accountRef: z.string().min(1),
  balanceType: z.string().regex(/^[A-Z]{4}$/),
  referenceDate: isoDateSchema.optional(),
  fetchedAt: isoDateTimeSchema,
});
export type FinanceProviderBalance = z.infer<
  typeof financeProviderBalanceSchema
>;

/**
 * Banks report several balance types per account and in no fixed order —
 * Lunar sends ITBD, ITAV and an OTHR that is only the reserved amount — so
 * every surface picks the one to show through this, never by position.
 */
export const FINANCE_BALANCE_PREFERENCE = ["CLAV", "CLBD", "ITAV", "XPCD"];

export function pickDisplayBalance<
  T extends { accountId: string; balanceType: string },
>(balances: readonly T[], accountId: string): T | undefined {
  const own = balances.filter((balance) => balance.accountId === accountId);
  for (const balanceType of FINANCE_BALANCE_PREFERENCE) {
    const match = own.find((balance) => balance.balanceType === balanceType);
    if (match) return match;
  }
  return own[0];
}

export const financeProviderTransactionSchema = financeMoneySchema.extend({
  accountRef: z.string().min(1),
  providerTxnId: z.string().min(1).optional(),
  transactionId: z.string().min(1).optional(),
  internalTransactionId: z.string().min(1).optional(),
  status: z.enum(["pending", "booked"]),
  bookingDate: isoDateSchema.optional(),
  valueDate: isoDateSchema,
  descriptor: z.string(),
  normalizedDescriptor: z.string(),
});
export type FinanceProviderTransaction = z.infer<
  typeof financeProviderTransactionSchema
>;

export const financeProviderTransactionPageSchema = z.object({
  transactions: z.array(financeProviderTransactionSchema),
  continuationKey: z.string().min(1).optional(),
});
export type FinanceProviderTransactionPage = z.infer<
  typeof financeProviderTransactionPageSchema
>;

export const financeAccountBudgetSchema = z.object({
  dailyFetchLimit: z.number().int().positive(),
  fetchesUsed: z.number().int().nonnegative(),
  budgetWindowStartedAt: isoDateTimeSchema,
  budgetTimezone: z.string().min(1),
  reservedManualFetches: z.number().int().nonnegative(),
  countsFailedAttempts: z.boolean(),
  attendedCallsExempt: z.boolean(),
  nextSyncAt: isoDateTimeSchema.optional(),
});
export type FinanceAccountBudget = z.infer<typeof financeAccountBudgetSchema>;

export const financeAccountSchema = z.object({
  id: z.string().min(1),
  provider: z.enum(["enable-banking", "csv"]),
  providerAccountRef: z.string().min(1),
  identificationHash: z.string().min(1),
  institutionId: z.string().min(1),
  institutionName: z.string().min(1),
  displayName: z.string().min(1),
  currency: financeCurrencySchema,
  connection: financeConnectionStateSchema,
  budget: financeAccountBudgetSchema,
  lastSyncedAt: isoDateTimeSchema.optional(),
  lastBookingDate: isoDateSchema.optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type FinanceAccount = z.infer<typeof financeAccountSchema>;

export const financeBalanceSchema = financeProviderBalanceSchema
  .omit({ accountRef: true })
  .extend({
    id: z.string().min(1),
    accountId: z.string().min(1),
  });
export type FinanceBalance = z.infer<typeof financeBalanceSchema>;

export const financeMatchMethodSchema = z.enum([
  "exact",
  "rule",
  "llm",
  "manual",
]);
export type FinanceMatchMethod = z.infer<typeof financeMatchMethodSchema>;

const financeLedgerBaseSchema = financeMoneySchema.extend({
  id: z.string().min(1),
  accountId: z.string().min(1),
  effectiveDate: isoDateSchema,
  descriptor: z.string(),
  normalizedDescriptor: z.string(),
  merchantFingerprint: z.string().min(1).optional(),
  category: z.string().min(1).optional(),
  linkedLedgerId: z.string().min(1).optional(),
  matchMethod: financeMatchMethodSchema.optional(),
  matchConfidence: z.number().min(0).max(1).optional(),
  transferId: z.string().min(1).optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});

export const financeBankLedgerEntrySchema = financeLedgerBaseSchema.extend({
  origin: z.literal("bank"),
  state: z.enum(["pending", "booked", "void"]),
  identityKind: z.enum(["provider", "synthetic"]),
  providerTxnId: z.string().min(1).optional(),
  syntheticKey: z.string().min(1).optional(),
  promotedFrom: z.string().min(1).optional(),
  bookingDate: isoDateSchema.optional(),
  valueDate: isoDateSchema,
  firstSeenAt: isoDateTimeSchema,
  lastSeenAt: isoDateTimeSchema,
});
export type FinanceBankLedgerEntry = z.infer<
  typeof financeBankLedgerEntrySchema
>;

export const financeManualLedgerEntrySchema = financeLedgerBaseSchema.extend({
  origin: z.literal("manual"),
  state: z.enum(["active", "linked", "void"]),
  note: z.string().optional(),
});
export type FinanceManualLedgerEntry = z.infer<
  typeof financeManualLedgerEntrySchema
>;

export const financeProjectedLedgerEntrySchema = financeLedgerBaseSchema.extend(
  {
    origin: z.literal("projected"),
    state: z.enum(["expected", "linked", "missed", "void"]),
    // Absent on a one-off expected expense entered by hand — a flight booked
    // next week — which has no recurring rule behind it.
    recurringRuleId: z.string().min(1).optional(),
    expectedWindowStart: isoDateSchema,
    expectedWindowEnd: isoDateSchema,
  },
);
export type FinanceProjectedLedgerEntry = z.infer<
  typeof financeProjectedLedgerEntrySchema
>;

export const financeLedgerEntrySchema = z.discriminatedUnion("origin", [
  financeBankLedgerEntrySchema,
  financeManualLedgerEntrySchema,
  financeProjectedLedgerEntrySchema,
]);
export type FinanceLedgerEntry = z.infer<typeof financeLedgerEntrySchema>;

export const financeTransferSchema = z.object({
  id: z.string().min(1),
  debitLedgerId: z.string().min(1),
  creditLedgerId: z.string().min(1),
  confidence: z.number().min(0).max(1),
  createdAt: isoDateTimeSchema,
});
export type FinanceTransfer = z.infer<typeof financeTransferSchema>;

export const financeRecurrenceSchema = z.discriminatedUnion("cadence", [
  z.object({
    cadence: z.literal("daily"),
    interval: z.number().int().positive().default(1),
  }),
  z.object({
    cadence: z.literal("weekly"),
    interval: z.number().int().positive().default(1),
    weekday: z.number().int().min(0).max(6),
  }),
  // Two fixed days per month (salary on the 1st and 15th, say). Unlike a
  // monthly rule at interval 1 this fires twice, so it cannot be expressed as
  // an interval over the monthly variant.
  z.object({
    cadence: z.literal("semiMonthly"),
    firstDay: z.number().int().min(1).max(31),
    secondDay: z.number().int().min(1).max(31),
  }),
  z.object({
    cadence: z.literal("monthly"),
    interval: z.number().int().positive().default(1),
    dayOfMonth: z.number().int().min(1).max(31),
  }),
  z.object({
    cadence: z.literal("yearly"),
    interval: z.number().int().positive().default(1),
    month: z.number().int().min(1).max(12),
    dayOfMonth: z.number().int().min(1).max(31),
  }),
]);
export type FinanceRecurrence = z.infer<typeof financeRecurrenceSchema>;
export type FinanceCadence = FinanceRecurrence["cadence"];

// ---------------------------------------------------------------------------
// Payroll
//
// A payout is a recurring income rule whose amount is derived rather than
// typed: gross pay for a pay period, minus an ordered set of deduction lines
// from a reusable profile. Gross comes from the hour tracker (hours × the
// job's hourly rate) or from a fixed monthly figure. The rule's recurrence is
// the payout date; `cycleCloseDay` is the day hours close, so a payout on the
// 25th with a close on the 10th pays for the 11th of the previous month
// through the 10th of this one.
// ---------------------------------------------------------------------------

/**
 * One deduction, applied in order.
 *
 * `base` picks what the line is computed on: `gross`, or `taxable` — gross
 * minus every earlier line marked `reducesTaxableBase`. That is enough to
 * express Danish payroll: pension and ATP reduce the base, AM-bidrag is 8% of
 * what is left, A-skat is the trækprocent of what is left after AM-bidrag and
 * the monthly personfradrag (`allowanceMinor`).
 */
export const financeDeductionLineSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(60),
  kind: z.enum(["percent", "fixed"]),
  /** Percent of the base, for `percent`. */
  ratePercent: z.number().min(0).max(100).optional(),
  /** Per payout, for `fixed`. */
  amountMinor: z.number().int().nonnegative().optional(),
  base: z.enum(["gross", "taxable"]),
  /** Subtracted from the base before the rate applies, per payout. */
  allowanceMinor: z.number().int().nonnegative().optional(),
  reducesTaxableBase: z.boolean(),
});
export type FinanceDeductionLine = z.infer<typeof financeDeductionLineSchema>;

export const financeDeductionProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  currency: financeCurrencySchema,
  lines: z.array(financeDeductionLineSchema),
  notes: z.string().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type FinanceDeductionProfile = z.infer<
  typeof financeDeductionProfileSchema
>;

export const financeDeductionProfileInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  currency: financeCurrencySchema,
  lines: z.array(financeDeductionLineSchema).max(20),
  notes: z.string().trim().max(2_000).optional(),
});
export type FinanceDeductionProfileInput = z.infer<
  typeof financeDeductionProfileInputSchema
>;

export const financePayoutSourceSchema = z.discriminatedUnion("kind", [
  /** Hours × rate, both supplied by the hour tracker's job. */
  z.object({ kind: z.literal("hours"), jobId: z.string().min(1) }),
  z.object({
    kind: z.literal("fixed"),
    grossMinor: z.number().int().nonnegative(),
  }),
]);
export type FinancePayoutSource = z.infer<typeof financePayoutSourceSchema>;

/** A hand correction to one payout, keyed by its payout date. */
export const financePayoutOverrideSchema = z.object({
  payoutDate: isoDateSchema,
  workedMinutes: z.number().int().nonnegative().optional(),
  grossMinor: z.number().int().nonnegative().optional(),
  netMinor: z.number().int().nonnegative().optional(),
  note: z.string().trim().max(500).optional(),
});
export type FinancePayoutOverride = z.infer<typeof financePayoutOverrideSchema>;

export const financePayoutConfigSchema = z.object({
  source: financePayoutSourceSchema,
  /** Last day of the month whose hours count towards this month's payout. */
  cycleCloseDay: z.number().int().min(1).max(28),
  /** First day any hours count. The first payout's period starts here. */
  employmentStart: isoDateSchema,
  deductionProfileId: z.string().min(1).optional(),
  overrides: z.array(financePayoutOverrideSchema).default([]),
});
export type FinancePayoutConfig = z.infer<typeof financePayoutConfigSchema>;

export const financeRecurringRuleSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  name: z.string().min(1),
  direction: z.enum(["expense", "income"]),
  amountKind: z.enum(["fixed", "variable"]),
  amountMinor: z.number().int().nonnegative(),
  currency: financeCurrencySchema,
  recurrence: financeRecurrenceSchema,
  anchorDate: isoDateSchema,
  matchTolerancePercent: z.number().min(0).max(100),
  matchWindowDays: z.number().int().nonnegative(),
  merchantFingerprint: z.string().min(1).optional(),
  status: z.enum(["active", "paused"]),
  endDate: isoDateSchema.optional(),
  /** Present makes this a payout: `amountMinor` is then the latest estimate
   *  of the next net payout, rewritten on every projection. */
  payout: financePayoutConfigSchema.optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type FinanceRecurringRule = z.infer<typeof financeRecurringRuleSchema>;

export const financePayoutLineResultSchema = z.object({
  lineId: z.string().min(1),
  name: z.string().min(1),
  baseMinor: z.number().int().nonnegative(),
  amountMinor: z.number().int().nonnegative(),
});
export type FinancePayoutLineResult = z.infer<
  typeof financePayoutLineResultSchema
>;

export const financePayoutPeriodSchema = z.object({
  payoutDate: isoDateSchema,
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
  /** `open` while hours still accrue, `closed` between close and payout. */
  phase: z.enum(["upcoming", "open", "closed", "paid"]),
  /** Shorter than a full cycle — the first month, or a clipped employment. */
  partial: z.boolean(),
  loggedMinutes: z.number().int().nonnegative(),
  /** Logged plus the job's expected hours over the days still to come. */
  projectedMinutes: z.number().int().nonnegative(),
  hourlyRateMinor: z.number().int().nonnegative().optional(),
  grossMinor: z.number().int().nonnegative(),
  lines: z.array(financePayoutLineResultSchema),
  deductionsMinor: z.number().int().nonnegative(),
  netMinor: z.number().int().nonnegative(),
  currency: financeCurrencySchema,
  override: financePayoutOverrideSchema.optional(),
  projectedLedgerId: z.string().min(1).optional(),
  actual: z
    .object({
      ledgerId: z.string().min(1),
      amountMinor: z.number().int(),
      currency: financeCurrencySchema,
      effectiveDate: isoDateSchema,
      descriptor: z.string(),
    })
    .optional(),
  /** actual − estimate, in the payout currency, when both exist. */
  varianceMinor: z.number().int().optional(),
});
export type FinancePayoutPeriod = z.infer<typeof financePayoutPeriodSchema>;

export const financePayoutScheduleResponseSchema = z.object({
  rule: financeRecurringRuleSchema,
  profile: financeDeductionProfileSchema.nullable(),
  periods: z.array(financePayoutPeriodSchema),
});
export type FinancePayoutScheduleResponse = z.infer<
  typeof financePayoutScheduleResponseSchema
>;

export const financePayoutOverrideInputSchema = financePayoutOverrideSchema
  .omit({ payoutDate: true })
  .extend({
    workedMinutes: z.number().int().nonnegative().nullable().optional(),
    grossMinor: z.number().int().nonnegative().nullable().optional(),
    netMinor: z.number().int().nonnegative().nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  });
export type FinancePayoutOverrideInput = z.infer<
  typeof financePayoutOverrideInputSchema
>;

export const financeRecurringCandidateSchema = z.object({
  accountId: z.string().min(1),
  merchantFingerprint: z.string().min(1),
  name: z.string().min(1),
  direction: z.enum(["expense", "income"]),
  amountMinor: z.number().int().nonnegative(),
  currency: financeCurrencySchema,
  suggestedCadence: z.enum(["weekly", "monthly"]),
  intervalDays: z.number().int().positive(),
  confidence: z.number().min(0).max(1),
});
export type FinanceRecurringCandidate = z.infer<
  typeof financeRecurringCandidateSchema
>;

export const financeMatchReviewSchema = z.object({
  id: z.string().min(1),
  sourceLedgerId: z.string().min(1),
  candidateBankLedgerId: z.string().min(1),
  confidence: z.number().min(0).max(1),
  status: z.enum(["pending", "accepted", "rejected"]),
  createdAt: isoDateTimeSchema,
  resolvedAt: isoDateTimeSchema.optional(),
});
export type FinanceMatchReview = z.infer<typeof financeMatchReviewSchema>;

export const financeFxSnapshotSchema = z.object({
  date: isoDateSchema,
  baseCurrency: financeCurrencySchema,
  quoteCurrency: financeCurrencySchema,
  rateMicros: z.number().int().positive(),
  source: z.string().min(1),
  fetchedAt: isoDateTimeSchema,
});
export type FinanceFxSnapshot = z.infer<typeof financeFxSnapshotSchema>;

// The ledger stores a category *name*, not a reference. This catalog manages
// the vocabulary — renaming cascades over ledger rows and merchants — which
// keeps the LLM classifier contract (it emits names) unchanged.
export const financeCategorySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  sortOrder: z.number().int(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type FinanceCategory = z.infer<typeof financeCategorySchema>;

export const financeCategoryInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  sortOrder: z.number().int().optional(),
});
export type FinanceCategoryInput = z.infer<typeof financeCategoryInputSchema>;

export const financeCategoryDeleteSchema = z.object({
  /** Move affected rows here instead of clearing their category. */
  reassignTo: z.string().trim().min(1).max(60).optional(),
});
export type FinanceCategoryDelete = z.infer<typeof financeCategoryDeleteSchema>;

export const financeFxSourceSchema = z.enum(["frankfurter"]);
export type FinanceFxSource = z.infer<typeof financeFxSourceSchema>;

export const financeSettingsSchema = z.object({
  baseCurrency: financeCurrencySchema,
  fxSource: financeFxSourceSchema,
  fxUpdatedAt: isoDateTimeSchema.optional(),
});
export type FinanceSettings = z.infer<typeof financeSettingsSchema>;

export const financeSettingsInputSchema = financeSettingsSchema
  .pick({ baseCurrency: true, fxSource: true })
  .partial();
export type FinanceSettingsInput = z.infer<typeof financeSettingsInputSchema>;

export const financeForecastSchema = z.object({
  currency: financeCurrencySchema,
  asOfDate: isoDateSchema,
  currentBalanceMinor: z.number().int(),
  recurringExpensesDueMinor: z.number().int().nonnegative(),
  expectedIncomeMinor: z.number().int().nonnegative(),
  discretionaryDailyRateMinor: z.number().int().nonnegative(),
  daysRemaining: z.number().int().nonnegative(),
  p25Minor: z.number().int(),
  p50Minor: z.number().int(),
  p75Minor: z.number().int(),
});
export type FinanceForecast = z.infer<typeof financeForecastSchema>;

/**
 * Recurring rules rolled up to a monthly figure in the base currency.
 *
 * Converted server-side, where the dated FX snapshots are. Rules whose
 * currency has no rate are reported separately rather than folded in at par —
 * adding 100 DKK to a euro total as if it were 100 EUR is the exact bug this
 * shape exists to make impossible.
 */
export const financeRecurringCommitmentSchema = z.object({
  currency: financeCurrencySchema,
  expenseMinor: z.number().int().nonnegative(),
  incomeMinor: z.number().int().nonnegative(),
  unconvertedByCurrency: z.array(
    financeMoneySchema.extend({
      direction: z.enum(["expense", "income"]),
    }),
  ),
});
export type FinanceRecurringCommitment = z.infer<
  typeof financeRecurringCommitmentSchema
>;

/**
 * Holdings outside the bank ledger, counted in net worth only. Balances,
 * budgets and the forecast stay cash: a brokerage NAV moves with the market,
 * and spending it is a sale, not a transaction.
 */
export const financeInvestmentSchema = z.object({
  source: z.literal("ibkr"),
  label: z.string().min(1),
  asOf: isoDateSchema,
  value: financeMoneySchema,
  /** `value` in the finance base currency; absent when no rate applies. */
  valueBase: financeMoneySchema.optional(),
});
export type FinanceInvestment = z.infer<typeof financeInvestmentSchema>;

export const financeDashboardResponseSchema = z.object({
  accounts: z.array(financeAccountSchema),
  balances: z.array(financeBalanceSchema),
  aggregateBalances: z.array(financeMoneySchema),
  investments: z.array(financeInvestmentSchema).default([]),
  /** Cash plus investments: the base-currency total first, then anything unconverted. */
  netWorth: z.array(financeMoneySchema).default([]),
  monthly: financeMoneySchema.extend({
    spendMinor: z.number().int().nonnegative(),
    incomeMinor: z.number().int().nonnegative(),
    unconvertedByCurrency: z.array(financeMoneySchema),
  }),
  ledger: z.array(financeLedgerEntrySchema),
  /**
   * Each ledger row's amount in `monthly.currency` at its own date's rate,
   * keyed by row id. A row with no applicable rate is absent, so anything that
   * adds rows together must go through this and never through `amountMinor`.
   */
  baseAmounts: z.record(z.string(), z.number().int()).default({}),
  /** Rows cancelled by an equal and opposite row: neither is spend or income. */
  reversalIds: z.array(z.string()).default([]),
  recurringRules: z.array(financeRecurringRuleSchema),
  recurringCommitment: financeRecurringCommitmentSchema,
  recurringCandidates: z.array(financeRecurringCandidateSchema),
  matchReviews: z.array(financeMatchReviewSchema),
  categories: z.array(financeCategorySchema),
  deductionProfiles: z.array(financeDeductionProfileSchema).default([]),
  settings: financeSettingsSchema,
  forecast: financeForecastSchema.optional(),
});
export type FinanceDashboardResponse = z.infer<
  typeof financeDashboardResponseSchema
>;

// The redirect URL is derived server-side from the public site origin rather
// than sent by the client: Enable Banking whitelists it, and the desktop app's
// own origin is not a valid callback host.
export const financeBeginLinkRequestSchema = z.object({
  institutionId: z.string().min(1),
});
export type FinanceBeginLinkRequest = z.infer<
  typeof financeBeginLinkRequestSchema
>;

export const financeBeginLinkResponseSchema = z.object({
  linkUrl: z.url(),
});
export type FinanceBeginLinkResponse = z.infer<
  typeof financeBeginLinkResponseSchema
>;

export const financeCompleteLinkRequestSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
});
export type FinanceCompleteLinkRequest = z.infer<
  typeof financeCompleteLinkRequestSchema
>;

export const financeManualEntryInputSchema = z.object({
  accountId: z.string().min(1),
  amountMinor: z.number().int().positive(),
  currency: financeCurrencySchema,
  direction: z.enum(["expense", "income"]).default("expense"),
  effectiveDate: isoDateSchema,
  descriptor: z.string().trim().min(1).max(500),
  note: z.string().trim().max(2_000).optional(),
});
export type FinanceManualEntryInput = z.infer<
  typeof financeManualEntryInputSchema
>;

// A one-off expense you already know is coming. Materializes as a projected
// ledger entry with no recurring rule, so it feeds the forecast and links to
// the real bank transaction once it lands.
export const financeExpectedEntryInputSchema = z.object({
  accountId: z.string().min(1),
  amountMinor: z.number().int().positive(),
  currency: financeCurrencySchema,
  direction: z.enum(["expense", "income"]).default("expense"),
  effectiveDate: isoDateSchema,
  descriptor: z.string().trim().min(1).max(500),
  category: z.string().trim().min(1).max(60).optional(),
  /** Days either side of the date a real transaction may land and still match. */
  matchWindowDays: z.number().int().min(0).max(60).default(5),
});
export type FinanceExpectedEntryInput = z.infer<
  typeof financeExpectedEntryInputSchema
>;

export const financeLedgerEntryUpdateSchema = z
  .object({
    category: z.string().trim().min(1).max(60).nullable(),
    descriptor: z.string().trim().min(1).max(500),
    note: z.string().trim().max(2_000).nullable(),
    amountMinor: z.number().int().positive(),
    direction: z.enum(["expense", "income"]),
    effectiveDate: isoDateSchema,
    /** Also categorize the merchant so sibling and future rows follow. */
    applyToMerchant: z.boolean(),
  })
  .partial();
export type FinanceLedgerEntryUpdate = z.infer<
  typeof financeLedgerEntryUpdateSchema
>;

export const financeRecurringRuleInputSchema = financeRecurringRuleSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type FinanceRecurringRuleInput = z.infer<
  typeof financeRecurringRuleInputSchema
>;

export const financeAccountSettingsInputSchema = financeAccountBudgetSchema
  .pick({
    dailyFetchLimit: true,
    budgetTimezone: true,
    reservedManualFetches: true,
    countsFailedAttempts: true,
    attendedCallsExempt: true,
  })
  .partial()
  .extend({
    displayName: z.string().trim().min(1).max(120).optional(),
  });
export type FinanceAccountSettingsInput = z.infer<
  typeof financeAccountSettingsInputSchema
>;

export const financeMatchDecisionSchema = z.object({
  action: z.enum(["accept", "reject", "unlink"]),
});
export type FinanceMatchDecision = z.infer<typeof financeMatchDecisionSchema>;

/** Attaching a projection or manual entry to a bank row by hand. */
export const financeManualLinkInputSchema = z.object({
  bankLedgerId: z.string().min(1),
});
export type FinanceManualLinkInput = z.infer<
  typeof financeManualLinkInputSchema
>;

export const financeSyncResponseSchema = z.object({
  status: z.enum(["synced", "budget_exhausted", "reconnect_required"]),
  fetchedAt: isoDateTimeSchema.optional(),
  callsUsed: z.number().int().nonnegative(),
  nextSyncAt: isoDateTimeSchema.optional(),
});
export type FinanceSyncResponse = z.infer<typeof financeSyncResponseSchema>;

export const financeCsvImportInputSchema = z.object({
  sourceId: z.string().trim().min(1).max(120),
  displayName: z.string().trim().min(1).max(120),
  currency: financeCurrencySchema,
  csv: z.string().min(1).max(10_000_000),
});
export type FinanceCsvImportInput = z.infer<typeof financeCsvImportInputSchema>;

export const financeNaturalEntryInputSchema = z.object({
  accountId: z.string().min(1),
  text: z.string().trim().min(1).max(1_000),
});
export type FinanceNaturalEntryInput = z.infer<
  typeof financeNaturalEntryInputSchema
>;

export const financeNarrativeResponseSchema = z.object({
  narrative: z.string(),
});
export type FinanceNarrativeResponse = z.infer<
  typeof financeNarrativeResponseSchema
>;

// ---------------------------------------------------------------------------
// Budgeting
//
// An envelope is a spending plan for a set of categories over a repeating
// period. Two kinds share the shape because they share almost all the machinery
// — the period grid, the category match, the ledger scan:
//
//   capped   `limitMinor` is what may be spent per period.
//   sinking  `limitMinor` is a total to accumulate by `targetDate`, and the
//            per-period contribution is derived from what is left and how many
//            periods remain. Setting money aside is not observable from a bank
//            feed, so contributions are recorded explicitly; spend in the
//            envelope's categories draws the balance back down.
//
// Categories are matched by *name*, exactly as ledger rows store them, so an
// envelope survives the category catalog being renamed the same way a merchant
// rule does. A category may belong to at most one active envelope — overlapping
// envelopes would double-count the same transaction into two plans.
// ---------------------------------------------------------------------------

export const financeEnvelopeKindSchema = z.enum(["capped", "sinking"]);
export type FinanceEnvelopeKind = z.infer<typeof financeEnvelopeKindSchema>;

export const financeEnvelopePeriodSchema = z.enum([
  "weekly",
  "monthly",
  "quarterly",
  "yearly",
]);
export type FinanceEnvelopePeriod = z.infer<typeof financeEnvelopePeriodSchema>;

/**
 * What happens to an unspent (or overspent) balance at the period boundary.
 * `surplus` carries only what was left over; `both` also carries an overspend,
 * which is true envelope accounting and means one bad month eats into the next.
 */
export const financeEnvelopeRolloverSchema = z.enum([
  "none",
  "surplus",
  "both",
]);
export type FinanceEnvelopeRollover = z.infer<
  typeof financeEnvelopeRolloverSchema
>;

export const financeEnvelopeContributionSchema = z.object({
  id: z.string().min(1),
  date: isoDateSchema,
  /** Negative withdraws from the fund without it being a tracked expense. */
  amountMinor: z.number().int(),
  note: z.string().trim().max(500).optional(),
  createdAt: isoDateTimeSchema,
});
export type FinanceEnvelopeContribution = z.infer<
  typeof financeEnvelopeContributionSchema
>;

export const financeEnvelopeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: financeEnvelopeKindSchema,
  /** Category names this envelope covers. Empty is legal for a sinking fund
   *  funded purely by contributions with no matching spend. */
  categories: z.array(z.string().min(1)),
  /** Also count rows with no category at all. At most one envelope may. */
  includeUncategorized: z.boolean(),
  /** Narrows the envelope to one account; absent means every account. */
  accountId: z.string().min(1).optional(),
  currency: financeCurrencySchema,
  /** Per-period cap for `capped`, total target for `sinking`. */
  limitMinor: z.number().int().nonnegative(),
  period: financeEnvelopePeriodSchema,
  /** Day the quarterly/yearly grid starts on, capped at 28 so every month has
   *  one. A monthly envelope follows the pay cycle instead and reads this only
   *  while no salary is known. Ignored for `weekly`. */
  periodStartDay: z.number().int().min(1).max(28),
  rollover: financeEnvelopeRolloverSchema,
  /** No period before this counts, and it floors the rollover walk-back. */
  startDate: isoDateSchema,
  /** When a sinking fund has to be full. */
  targetDate: isoDateSchema.optional(),
  contributions: z.array(financeEnvelopeContributionSchema),
  status: z.enum(["active", "archived"]),
  sortOrder: z.number().int(),
  notes: z.string().max(2_000).optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type FinanceEnvelope = z.infer<typeof financeEnvelopeSchema>;

const financeEnvelopeFields = {
  name: z.string().trim().min(1).max(80),
  kind: financeEnvelopeKindSchema,
  categories: z.array(z.string().trim().min(1).max(60)).max(40),
  includeUncategorized: z.boolean(),
  accountId: z.string().min(1).optional(),
  // No currency: an envelope is always in the base currency, because its spend
  // is measured from base-converted ledger rows.
  limitMinor: z.number().int().nonnegative(),
  period: financeEnvelopePeriodSchema,
  periodStartDay: z.number().int().min(1).max(28),
  rollover: financeEnvelopeRolloverSchema,
  startDate: isoDateSchema.optional(),
  targetDate: isoDateSchema.optional(),
  status: z.enum(["active", "archived"]),
  sortOrder: z.number().int().optional(),
  notes: z.string().trim().max(2_000).optional(),
};

export const financeEnvelopeInputSchema = z.object({
  ...financeEnvelopeFields,
  kind: financeEnvelopeFields.kind.default("capped"),
  categories: financeEnvelopeFields.categories.default([]),
  includeUncategorized:
    financeEnvelopeFields.includeUncategorized.default(false),
  period: financeEnvelopeFields.period.default("monthly"),
  periodStartDay: financeEnvelopeFields.periodStartDay.default(1),
  rollover: financeEnvelopeFields.rollover.default("none"),
  status: financeEnvelopeFields.status.default("active"),
});
export type FinanceEnvelopeInput = z.infer<typeof financeEnvelopeInputSchema>;
/** What a caller sends: the schema fills in kind, period, rollover and status,
 *  so requiring them of the client would be requiring it to restate defaults. */
export type FinanceEnvelopeInputPayload = z.input<
  typeof financeEnvelopeInputSchema
>;

// Built from the fields without their defaults: zod 4 applies a default even
// inside `.partial()`, so a PATCH naming only `startDate` used to reset
// categories to [] and rollover to "none".
export const financeEnvelopeUpdateSchema = z
  .object(financeEnvelopeFields)
  .partial()
  .extend({ notes: z.string().trim().max(2_000).nullable().optional() });
export type FinanceEnvelopeUpdate = z.infer<typeof financeEnvelopeUpdateSchema>;
export type FinanceEnvelopeUpdatePayload = z.input<
  typeof financeEnvelopeUpdateSchema
>;

export const financeEnvelopeContributionInputSchema = z.object({
  amountMinor: z
    .number()
    .int()
    .refine((value) => value !== 0, {
      message: "Expected a non-zero amount",
    }),
  date: isoDateSchema.optional(),
  note: z.string().trim().max(500).optional(),
});
export type FinanceEnvelopeContributionInput = z.infer<
  typeof financeEnvelopeContributionInputSchema
>;

/**
 * One envelope resolved against the ledger for one period. Every figure is in
 * the envelope's currency and already converted, so nothing downstream needs
 * the FX table.
 */
export const financeEnvelopeStatusSchema = z.object({
  envelopeId: z.string().min(1),
  name: z.string().min(1),
  kind: financeEnvelopeKindSchema,
  currency: financeCurrencySchema,
  period: financeEnvelopePeriodSchema,
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
  limitMinor: z.number().int().nonnegative(),
  /** Carried in from earlier periods; zero unless `rollover` allows it. */
  carryInMinor: z.number().int(),
  /** Net of refunds: a returned purchase did not cost anything. */
  spentMinor: z.number().int(),
  refundedMinor: z.number().int().nonnegative(),
  /** Already-known future spend in this period, from projected entries. */
  committedMinor: z.number().int().nonnegative(),
  /** Spend this period that paid a recurring rule, plus every commitment.
   *  Known in advance, so it is never extrapolated or paced. */
  fixedMinor: z.number().int().nonnegative().optional(),
  /** limit + carryIn − spent − committed. Negative means overspent. */
  availableMinor: z.number().int(),
  /** Spend + commitments + the variable run rate over the days that remain. */
  projectedMinor: z.number().int().nonnegative(),
  /** How far through the period we are, 0–1. */
  elapsedFraction: z.number().min(0).max(1),
  /** spent ÷ what a flat burn would have spent by now. Null before any time
   *  has elapsed, when the ratio is undefined rather than infinite. */
  paceRatio: z.number().nullable(),
  entryCount: z.number().int().nonnegative(),
  // Sinking only.
  savedMinor: z.number().int().optional(),
  contributedMinor: z.number().int().optional(),
  requiredPerPeriodMinor: z.number().int().nonnegative().optional(),
  periodsRemaining: z.number().int().nonnegative().optional(),
  onTrack: z.boolean().optional(),
});
export type FinanceEnvelopeStatus = z.infer<typeof financeEnvelopeStatusSchema>;

/** One period of an envelope's rollover walk-back. */
export const financeRolloverPeriodSchema = z.object({
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
  limitMinor: z.number().int().nonnegative(),
  spentMinor: z.number().int(),
  carryInMinor: z.number().int(),
  /** limit + carryIn − spent, before the `surplus` floor. */
  remainingMinor: z.number().int(),
  /** What actually carried forward — floored at zero under `surplus`. */
  carryOutMinor: z.number().int(),
});
export type FinanceRolloverPeriod = z.infer<typeof financeRolloverPeriodSchema>;

export const financeUnbudgetedCategorySchema = z.object({
  category: z.string().nullable(),
  spentMinor: z.number().int().nonnegative(),
  entryCount: z.number().int().nonnegative(),
});
export type FinanceUnbudgetedCategory = z.infer<
  typeof financeUnbudgetedCategorySchema
>;

export const financeBudgetAlertKindSchema = z.enum([
  "envelope_exceeded",
  "envelope_projected_overspend",
  "envelope_pace",
  "unbudgeted_spend",
  "sinking_underfunded",
  "runway_low",
  "income_missed",
  "subscription_increase",
  "envelope_limit_below_fixed",
  "recurring_untracked",
]);
export type FinanceBudgetAlertKind = z.infer<
  typeof financeBudgetAlertKindSchema
>;

export const financeBudgetAlertSeveritySchema = z.enum([
  "info",
  "warning",
  "critical",
]);
export type FinanceBudgetAlertSeverity = z.infer<
  typeof financeBudgetAlertSeveritySchema
>;

export const financeBudgetAlertSchema = z.object({
  id: z.string().min(1),
  /** Stable identity across evaluations, so re-running does not duplicate. */
  key: z.string().min(1),
  kind: financeBudgetAlertKindSchema,
  severity: financeBudgetAlertSeveritySchema,
  title: z.string().min(1),
  detail: z.string(),
  envelopeId: z.string().min(1).optional(),
  category: z.string().min(1).optional(),
  currency: financeCurrencySchema,
  periodStart: isoDateSchema.optional(),
  periodEnd: isoDateSchema.optional(),
  /** Raw figures behind the text, so a client can render its own phrasing. */
  metrics: z.record(z.string(), z.number()),
  status: z.enum(["open", "acknowledged", "resolved"]),
  firstSeenAt: isoDateTimeSchema,
  lastSeenAt: isoDateTimeSchema,
  acknowledgedAt: isoDateTimeSchema.optional(),
  /**
   * The severity as it stood when the alert was acknowledged.
   *
   * A worsening condition reopens an acknowledged alert, so this being lower
   * than `severity` is the whole explanation for an alert that came back. It
   * was recorded server-side from the start and simply never serialized, which
   * left that behaviour looking like a bug from the UI.
   */
  acknowledgedSeverity: financeBudgetAlertSeveritySchema.optional(),
  resolvedAt: isoDateTimeSchema.optional(),
});
export type FinanceBudgetAlert = z.infer<typeof financeBudgetAlertSchema>;

export const financeBudgetAlertDecisionSchema = z.object({
  action: z.enum(["acknowledge", "reopen", "resolve"]),
});
export type FinanceBudgetAlertDecision = z.infer<
  typeof financeBudgetAlertDecisionSchema
>;

/**
 * One envelope with everything needed to judge its limit in one place: the
 * current period's status, the rows that produced it, where the carried
 * balance came from, and the alerts that name it.
 */
export const financeEnvelopeDetailSchema = z.object({
  envelope: financeEnvelopeSchema,
  status: financeEnvelopeStatusSchema,
  currency: financeCurrencySchema,
  asOfDate: isoDateSchema,
  /** The rows charged to this envelope in the current period, newest first. */
  entries: z.array(financeLedgerEntrySchema),
  /** Oldest first, so it reads as the history it is. */
  rollover: z.array(financeRolloverPeriodSchema),
  alerts: z.array(financeBudgetAlertSchema),
});
export type FinanceEnvelopeDetail = z.infer<typeof financeEnvelopeDetailSchema>;

/**
 * The mechanical half of a suggestion. `advice` carries no action at all —
 * some things worth saying cannot be applied by pressing a button, and
 * inventing a fake action for them would make "apply" mean two things.
 */
export const financeBudgetSuggestionActionSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("set_limit"),
      envelopeId: z.string().min(1),
      limitMinor: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("create_envelope"),
      name: z.string().trim().min(1).max(80),
      categories: z.array(z.string().trim().min(1).max(60)).max(40),
      limitMinor: z.number().int().nonnegative(),
      period: financeEnvelopePeriodSchema,
      envelopeKind: financeEnvelopeKindSchema,
      rollover: financeEnvelopeRolloverSchema,
      targetDate: isoDateSchema.optional(),
    }),
    z.object({
      kind: z.literal("reallocate"),
      fromEnvelopeId: z.string().min(1),
      toEnvelopeId: z.string().min(1),
      amountMinor: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal("adjust_contribution"),
      envelopeId: z.string().min(1),
      amountMinor: z.number().int(),
    }),
    z.object({ kind: z.literal("advice") }),
  ],
);
export type FinanceBudgetSuggestionAction = z.infer<
  typeof financeBudgetSuggestionActionSchema
>;

export const financeBudgetSuggestionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  rationale: z.string(),
  /** Signed effect on monthly headroom, positive meaning money freed up. */
  impactMinor: z.number().int().optional(),
  currency: financeCurrencySchema,
  action: financeBudgetSuggestionActionSchema,
  status: z.enum(["open", "applied", "dismissed"]),
  generatedAt: isoDateTimeSchema,
  resolvedAt: isoDateTimeSchema.optional(),
});
export type FinanceBudgetSuggestion = z.infer<
  typeof financeBudgetSuggestionSchema
>;

export const financeBudgetSuggestionDecisionSchema = z.object({
  action: z.enum(["apply", "dismiss"]),
});
export type FinanceBudgetSuggestionDecision = z.infer<
  typeof financeBudgetSuggestionDecisionSchema
>;

export const financeBudgetTotalsSchema = z.object({
  currency: financeCurrencySchema,
  /** The budget month: the pay cycle, from payday to the day before the next,
   *  or the calendar month while no salary is known. Inclusive. */
  periodStart: isoDateSchema,
  periodEnd: isoDateSchema,
  /** Sum of capped limits plus this period's required sinking contributions. */
  plannedMinor: z.number().int().nonnegative(),
  spentMinor: z.number().int(),
  committedMinor: z.number().int().nonnegative(),
  availableMinor: z.number().int(),
  projectedMinor: z.number().int().nonnegative(),
  /** Spend this period that no envelope covers. */
  unbudgetedMinor: z.number().int().nonnegative(),
  incomeMinor: z.number().int().nonnegative(),
});
export type FinanceBudgetTotals = z.infer<typeof financeBudgetTotalsSchema>;

export const financeBudgetOverviewSchema = z.object({
  asOfDate: isoDateSchema,
  currency: financeCurrencySchema,
  envelopes: z.array(financeEnvelopeSchema),
  statuses: z.array(financeEnvelopeStatusSchema),
  unbudgeted: z.array(financeUnbudgetedCategorySchema),
  totals: financeBudgetTotalsSchema,
  alerts: z.array(financeBudgetAlertSchema),
  suggestions: z.array(financeBudgetSuggestionSchema),
  /** Rows no FX rate could convert. Left out of every total above rather than
   *  folded in at par, which would silently understate spend. */
  unconvertedByCurrency: z.array(financeMoneySchema),
});
export type FinanceBudgetOverview = z.infer<typeof financeBudgetOverviewSchema>;

/** A starter plan derived from history alone — no model involved. */
export const financeEnvelopeDraftSchema = z.object({
  name: z.string().min(1),
  categories: z.array(z.string().min(1)),
  currency: financeCurrencySchema,
  /** Median period spend, which resists the one-off that a mean would bake in. */
  medianMinor: z.number().int().nonnegative(),
  suggestedLimitMinor: z.number().int().nonnegative(),
  period: financeEnvelopePeriodSchema,
  periodsObserved: z.number().int().nonnegative(),
});
export type FinanceEnvelopeDraft = z.infer<typeof financeEnvelopeDraftSchema>;

export const financeLedgerQuerySchema = z.object({
  accountId: z.string().optional(),
  origin: z.enum(["bank", "manual", "projected"]).optional(),
  state: z
    .enum([
      "pending",
      "booked",
      "active",
      "linked",
      "expected",
      "missed",
      "void",
    ])
    .optional(),
  direction: z.enum(["expense", "income"]).optional(),
  category: z.string().optional(),
  uncategorized: z.boolean().optional(),
  from: z.string().optional().describe("ISO date, inclusive"),
  to: z.string().optional().describe("ISO date, inclusive"),
  search: z.string().optional(),
  minAmountMinor: z.number().int().optional(),
  maxAmountMinor: z.number().int().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
});
export type FinanceLedgerQueryInput = z.infer<typeof financeLedgerQuerySchema>;

export const financeSpendSummaryQuerySchema = z.object({
  from: z.string().min(1).describe("ISO date, inclusive"),
  to: z.string().min(1).describe("ISO date, inclusive"),
  accountId: z.string().optional(),
});
export type FinanceSpendSummaryQuery = z.infer<
  typeof financeSpendSummaryQuerySchema
>;

export const financeMatchReviewStatusSchema = z.enum([
  "pending",
  "accepted",
  "rejected",
]);
