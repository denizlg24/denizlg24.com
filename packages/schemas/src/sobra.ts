import { z } from "zod";

/** The contract between Sobra's API and its web, iPhone and Android clients. */

export const sobraDate = z.iso.date();
export const sobraCurrency = z.string().regex(/^[A-Z]{3}$/);
const id = z.uuid();
const minor = z.number().int();
const name = z.string().trim().min(1).max(60);

// --- Me --------------------------------------------------------------------

/** A budget month starts on a fixed day, or the day the salary lands. */
export const sobraMonthStart = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("day"), day: z.number().int().min(1).max(28) }),
  z.object({ kind: z.literal("payday") }),
]);

export const sobraNotifications = z.object({
  budgets: z.boolean(),
  bills: z.boolean(),
  banks: z.boolean(),
});

export const sobraMe = z.object({
  subject: z.string(),
  name: z.string(),
  owner: z.boolean(),
  currency: sobraCurrency,
  monthStart: sobraMonthStart,
  /** No salary has been seen yet, so `payday` falls back to the 1st. */
  salaryKnown: z.boolean(),
  /** The family sees what is left, never what it was spent on. */
  shareLeft: z.boolean(),
  notifications: sobraNotifications,
  unreadAlerts: z.number().int(),
});

export const sobraMePatch = z
  .object({
    name,
    currency: sobraCurrency,
    monthStart: sobraMonthStart,
    shareLeft: z.boolean(),
    notifications: sobraNotifications.partial(),
    timezone: z.string().min(1).max(60),
  })
  .partial();

// --- Categories ------------------------------------------------------------

export const sobraCategory = z.object({
  id,
  name: z.string(),
  kind: z.enum(["spending", "income"]),
  origin: z.enum(["default", "ai", "user"]),
  budgetId: id.nullable(),
  payments: z.number().int(),
});

export const sobraCategoryInput = z.object({ name });
export const sobraCategoryDelete = z.object({ moveTo: id.nullable() });

// --- Payments --------------------------------------------------------------

export const sobraPayment = z.object({
  id,
  date: sobraDate,
  shop: z.string(),
  /** The bank's own text. */
  detail: z.string(),
  amountMinor: minor,
  currency: sobraCurrency,
  /** In the member's currency; null while no exchange rate is known. */
  baseMinor: minor.nullable(),
  pending: z.boolean(),
  manual: z.boolean(),
  /** Left out of every total. */
  excluded: z.boolean(),
  transfer: z.boolean(),
  bill: z.boolean(),
  note: z.string().nullable(),
  account: z.object({ id, name: z.string() }),
  category: z.object({ id, name: z.string() }).nullable(),
  budget: z.object({ id, name: z.string() }).nullable(),
  /** Nobody is sure where this belongs; `category` is the best guess, if any. */
  toCheck: z.boolean(),
});

export const sobraPeriodKey = z.enum(["this", "last", "3m", "6m", "all"]);

export const sobraPaymentsQuery = z.object({
  period: sobraPeriodKey.default("this"),
  from: sobraDate.optional(),
  to: sobraDate.optional(),
  q: z.string().trim().max(80).optional(),
  /** A budget's id, or `none` for payments no budget covers. */
  budget: z.union([id, z.literal("none")]).optional(),
  category: z.union([id, z.literal("none")]).optional(),
  account: id.optional(),
  min: z.coerce.number().int().nonnegative().optional(),
  max: z.coerce.number().int().nonnegative().optional(),
  /** `spending` is the default; `in` is money received. */
  flow: z.enum(["spending", "in", "all"]).default("spending"),
  sort: z.enum(["date", "shop", "amount"]).default("date"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const sobraPayments = z.object({
  period: z.object({ start: sobraDate, end: sobraDate }),
  payments: z.array(sobraPayment),
  count: z.number().int(),
  /** Positive when money went out. */
  totalMinor: minor,
  averageMinor: minor,
  /** Every day of the period up to today; ignores a `from`/`to` day pick. */
  days: z.array(z.object({ date: sobraDate, spentMinor: minor })),
  /** Payments left out of the totals for want of an exchange rate. */
  unconverted: z.number().int(),
});

export const sobraPaymentInput = z.object({
  accountId: id.optional(),
  date: sobraDate,
  shop: name,
  /** Negative is money out. */
  amountMinor: minor.refine((value) => value !== 0, "amount_required"),
  currency: sobraCurrency.optional(),
  categoryId: id.nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});

export const sobraPaymentPatch = z
  .object({
    categoryId: id.nullable(),
    /** Apply the category to every payment to this shop, past and future. */
    always: z.boolean(),
    excluded: z.boolean(),
    shop: name,
    note: z.string().trim().max(300).nullable(),
  })
  .partial();

// --- Budgets ---------------------------------------------------------------

export const sobraRollover = z.enum(["none", "surplus", "both"]);

export const sobraBudgetInput = z.object({
  name,
  limitMinor: minor.positive(),
  rollover: sobraRollover,
  categoryIds: z.array(id).min(1).max(40),
});

export const sobraBudgetPatch = sobraBudgetInput.partial();

export const sobraBudgetStatus = z.object({
  id,
  name: z.string(),
  /** This month's limit before anything carried over. */
  limitMinor: minor,
  carryMinor: minor,
  /** limit + carry: what "left" is measured from. */
  availableMinor: minor,
  spentMinor: minor,
  leftMinor: minor,
  /** Bills this budget still has to pay this month. */
  billsMinor: minor,
  forecastMinor: minor,
  afterBillsMinor: minor,
  rollover: sobraRollover,
  categories: z.array(z.object({ id, name: z.string() })),
  /** Oldest first, this month last. */
  months: z.array(
    z.object({ start: sobraDate, end: sobraDate, spentMinor: minor }),
  ),
});

export const sobraPeriod = z.object({
  start: sobraDate,
  end: sobraDate,
  today: sobraDate,
  /** 1 on the first day. */
  day: z.number().int(),
  days: z.number().int(),
});

export const sobraBudgets = z.object({
  period: sobraPeriod,
  budgets: z.array(sobraBudgetStatus),
  /** Spending in categories no budget covers. */
  otherSpentMinor: minor,
  unconverted: z.number().int(),
  total: z.object({
    afterBillsMinor: minor,
    billsMinor: minor,
    availableMinor: minor,
    spentMinor: minor,
    leftMinor: minor,
    forecastMinor: minor,
  }),
});

export const sobraBudgetDetail = z.object({
  period: sobraPeriod,
  budget: sobraBudgetStatus,
  shops: z.array(
    z.object({ shop: z.string(), visits: z.number().int(), spentMinor: minor }),
  ),
  bills: z.array(
    z.object({
      id,
      name: z.string(),
      date: sobraDate,
      amountMinor: minor,
    }),
  ),
});

export const sobraBudgetSuggestion = z.object({
  name: z.string(),
  categoryIds: z.array(id),
  limitMinor: minor,
  spentMinor: minor,
  billsMinor: minor,
  /** The monthly average it is based on. */
  averageMinor: minor,
});

// --- Recurring -------------------------------------------------------------

export const sobraCadence = z.enum([
  "weekly",
  "monthly",
  "quarterly",
  "yearly",
]);

export const sobraRecurringInput = z.object({
  name,
  direction: z.enum(["out", "in"]),
  amountMinor: minor.positive(),
  currency: sobraCurrency.optional(),
  cadence: sobraCadence,
  /** Any date it falls on. */
  anchorDate: sobraDate,
  endDate: sobraDate.nullable().optional(),
  categoryId: id.nullable().optional(),
  accountId: id.nullable().optional(),
});

export const sobraRecurringPatch = sobraRecurringInput
  .extend({
    status: z.enum(["active", "paused", "dismissed"]),
    salary: z.boolean(),
  })
  .partial();

export const sobraRecurring = z.object({
  id,
  name: z.string(),
  direction: z.enum(["out", "in"]),
  amountMinor: minor,
  currency: sobraCurrency,
  baseMinor: minor.nullable(),
  cadence: sobraCadence,
  anchorDate: sobraDate,
  endDate: sobraDate.nullable(),
  nextDate: sobraDate.nullable(),
  lastPaidDate: sobraDate.nullable(),
  /** `suggested` was spotted in the payments but is not counted yet. */
  status: z.enum(["active", "paused", "suggested"]),
  found: z.boolean(),
  salary: z.boolean(),
  category: z.object({ id, name: z.string() }).nullable(),
  accountId: id.nullable(),
});

export const sobraAndroidUpdate = z
  .object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) })
  .nullable();

export const sobraShopBriefs = z.object({
  subject: z.string(),
  shops: z.array(
    z.object({
      name: z.string(),
      body: z.string(),
      href: z.string(),
    }),
  ),
});

export const sobraRecurringList = z.object({
  endsOn: sobraDate,
  dueOutMinor: minor,
  dueInMinor: minor,
  schedule: z.array(
    z.object({
      id,
      date: sobraDate,
      paymentId: id.nullable(),
      amountMinor: minor,
      status: z.enum([
        "paid",
        "received",
        "late",
        "due",
        "expected",
        "unmatched",
      ]),
    }),
  ),
  through: sobraDate,
  unconverted: z.number().int(),
  items: z.array(sobraRecurring),
  /** Active bills rolled up to one month. */
  monthlyOutMinor: minor,
  monthlyInMinor: minor,
});

/** How many new ones were found; they are listed as `suggested`. */
export const sobraRecurringFound = z.object({ found: z.number().int() });

export const sobraUpcoming = z.object({
  recurringId: id,
  name: z.string(),
  date: sobraDate,
  amountMinor: minor,
  budget: z.string().nullable(),
  late: z.boolean(),
});

// --- Overview --------------------------------------------------------------

export const sobraOverview = z.object({
  plan: z.object({
    afterBillsMinor: minor.nullable(),
    expectedIncomeMinor: minor,
    everydayMinor: minor,
    projectedNetMinor: minor,
    billCount: z.number().int(),
  }),
  period: sobraPeriod,
  currency: sobraCurrency,
  /** Null until there is a budget. */
  leftMinor: minor.nullable(),
  /** What is left after the bills to come, spread over the remaining days. */
  perDayMinor: minor.nullable(),
  availableMinor: minor.nullable(),
  spentMinor: minor,
  /** Last month at this same point; null without a last month. */
  lastSpentMinor: minor.nullable(),
  forecastMinor: minor,
  billsMinor: minor,
  incomeMinor: minor,
  /** Running totals; `null` past today for this month, past its end for last. */
  line: z.array(
    z.object({
      date: sobraDate,
      spentMinor: minor.nullable(),
      lastMinor: minor.nullable(),
      projectedMinor: minor.nullable(),
    }),
  ),
  toCheck: z.array(sobraPayment),
  toCheckCount: z.number().int(),
  upcoming: z.array(sobraUpcoming),
  budgets: z.array(sobraBudgetStatus),
  otherSpentMinor: minor,
  accounts: z.object({
    count: z.number().int(),
    syncedAt: z.iso.datetime().nullable(),
    needsRenewal: z.number().int(),
    syncing: z.boolean(),
  }),
  unconverted: z.number().int(),
});

// --- Banks and accounts ----------------------------------------------------

export const sobraBankOption = z.object({
  name: z.string(),
  country: z.string().length(2),
  logoUrl: z.string().nullable(),
  accessDays: z.number().int(),
});

export const sobraConnectInput = z.object({
  bank: z.string().min(1).max(200),
  country: z.string().regex(/^[A-Z]{2}$/),
});

export const sobraConnectResult = z.object({ url: z.url() });

/** Whether the owner has let this member link their bank at the provider. */
export const sobraBankAccess = z.object({
  step: z.enum(["none", "waiting", "ready"]),
  /** The member's own sign-in at the provider. */
  email: z.string().nullable(),
  /** The name of whoever runs this server. */
  owner: z.string().nullable(),
});

export const sobraBankAccessInput = z.object({
  email: z.string().trim().toLowerCase().max(200).pipe(z.email()),
});

/** For the owner alone. */
export const sobraBankAccessRequest = z.object({
  subject: z.string(),
  name: z.string(),
  email: z.string(),
  askedAt: z.iso.datetime(),
  sharedAt: z.iso.datetime().nullable(),
});

export const sobraBankAccessPatch = z.object({ shared: z.boolean() });

export const sobraConnection = z.object({
  id,
  bank: z.string(),
  country: z.string(),
  logoUrl: z.string().nullable(),
  status: z.enum(["active", "expiring", "expired", "failing"]),
  accessUntil: z.iso.datetime().nullable(),
  syncedAt: z.iso.datetime().nullable(),
  syncing: z.boolean(),
});

export const sobraAccount = z.object({
  id,
  name: z.string(),
  currency: sobraCurrency,
  balanceMinor: minor.nullable(),
  balanceAt: z.iso.datetime().nullable(),
  baseMinor: minor.nullable(),
  connectionId: id.nullable(),
  /** The family can see the balance. Off until the member turns it on. */
  shared: z.boolean(),
  /** Kept out of every total, and no longer synced. */
  hidden: z.boolean(),
});

export const sobraAccounts = z.object({
  connections: z.array(sobraConnection),
  accounts: z.array(sobraAccount),
  totalMinor: minor,
  /** False when this server has no bank provider set up. */
  canConnect: z.boolean(),
});

export const sobraAccountInput = z.object({
  name,
  currency: sobraCurrency.optional(),
});

export const sobraAccountPatch = z
  .object({ name, shared: z.boolean(), hidden: z.boolean() })
  .partial();

export const sobraSyncResult = z.object({
  synced: z.number().int(),
  /** Accounts the bank will not answer for again today. */
  waiting: z.number().int(),
  failed: z.number().int(),
  added: z.number().int(),
});

// --- Family ----------------------------------------------------------------

export const sobraFamily = z.object({
  people: z.array(
    z.object({
      subject: z.string(),
      name: z.string(),
      me: z.boolean(),
      currency: sobraCurrency,
      /** Null when they keep it to themselves, or have no budget. */
      budget: z
        .object({
          leftMinor: minor,
          spentMinor: minor,
          availableMinor: minor,
          forecastMinor: minor,
          endsOn: sobraDate,
        })
        .nullable(),
      accounts: z.array(
        z.object({
          name: z.string(),
          balanceMinor: minor.nullable(),
          currency: sobraCurrency,
        }),
      ),
    }),
  ),
});

// --- Alerts and push -------------------------------------------------------

export const sobraAlertKind = z.enum([
  "budget_near",
  "budget_over",
  "budget_forecast",
  "bill_due",
  "bill_changed",
  "bank_expiring",
  "bank_expired",
  "bank_ready",
  "bank_request",
]);

export const sobraAlert = z.object({
  id,
  kind: sobraAlertKind,
  title: z.string(),
  body: z.string(),
  /** A path both the web and the phone app understand. */
  href: z.string(),
  createdAt: z.iso.datetime(),
  read: z.boolean(),
  resolved: z.boolean(),
});

export const sobraPushDevice = z.discriminatedUnion("platform", [
  z.object({
    platform: z.literal("ios"),
    token: z.string().regex(/^[0-9a-f]{64,200}$/i),
    environment: z.enum(["development", "production"]),
  }),
  z.object({
    platform: z.literal("android"),
    token: z.string().min(20).max(4096),
  }),
  z.object({
    platform: z.literal("web"),
    endpoint: z.url().max(2048),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }),
]);

/** The token, or the endpoint for a browser. */
export const sobraPushForget = z.object({ address: z.string().max(4096) });
export const sobraPushKey = z.object({ publicKey: z.string().nullable() });

/** `GET /api/public/native-auth` on a practice server. */
export const sobraPracticeAuth = z.object({
  practice: z.literal(true),
  people: z.array(z.string()),
});

export type SobraMe = z.infer<typeof sobraMe>;
export type SobraMePatch = z.infer<typeof sobraMePatch>;
export type SobraMonthStart = z.infer<typeof sobraMonthStart>;
export type SobraCategory = z.infer<typeof sobraCategory>;
export type SobraPayment = z.infer<typeof sobraPayment>;
export type SobraPayments = z.infer<typeof sobraPayments>;
export type SobraPaymentsQuery = z.infer<typeof sobraPaymentsQuery>;
export type SobraPaymentInput = z.infer<typeof sobraPaymentInput>;
export type SobraPaymentPatch = z.infer<typeof sobraPaymentPatch>;
export type SobraPeriodKey = z.infer<typeof sobraPeriodKey>;
export type SobraPeriod = z.infer<typeof sobraPeriod>;
export type SobraRollover = z.infer<typeof sobraRollover>;
export type SobraBudgetInput = z.infer<typeof sobraBudgetInput>;
export type SobraBudgetPatch = z.infer<typeof sobraBudgetPatch>;
export type SobraBudgetStatus = z.infer<typeof sobraBudgetStatus>;
export type SobraBudgets = z.infer<typeof sobraBudgets>;
export type SobraBudgetDetail = z.infer<typeof sobraBudgetDetail>;
export type SobraBudgetSuggestion = z.infer<typeof sobraBudgetSuggestion>;
export type SobraCadence = z.infer<typeof sobraCadence>;
export type SobraRecurring = z.infer<typeof sobraRecurring>;
export type SobraRecurringInput = z.infer<typeof sobraRecurringInput>;
export type SobraRecurringPatch = z.infer<typeof sobraRecurringPatch>;
export type SobraRecurringList = z.infer<typeof sobraRecurringList>;
export type SobraUpcoming = z.infer<typeof sobraUpcoming>;
export type SobraOverview = z.infer<typeof sobraOverview>;
export type SobraBankOption = z.infer<typeof sobraBankOption>;
export type SobraConnectInput = z.infer<typeof sobraConnectInput>;
export type SobraBankAccess = z.infer<typeof sobraBankAccess>;
export type SobraBankAccessInput = z.infer<typeof sobraBankAccessInput>;
export type SobraBankAccessRequest = z.infer<typeof sobraBankAccessRequest>;
export type SobraConnection = z.infer<typeof sobraConnection>;
export type SobraAccount = z.infer<typeof sobraAccount>;
export type SobraAccounts = z.infer<typeof sobraAccounts>;
export type SobraAccountPatch = z.infer<typeof sobraAccountPatch>;
export type SobraSyncResult = z.infer<typeof sobraSyncResult>;
export type SobraFamily = z.infer<typeof sobraFamily>;
export type SobraAlert = z.infer<typeof sobraAlert>;
export type SobraAlertKind = z.infer<typeof sobraAlertKind>;
export type SobraPushDevice = z.infer<typeof sobraPushDevice>;
