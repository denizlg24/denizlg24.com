import type { SobraMonthStart } from "@repo/schemas/sobra";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const money = (name: string) => bigint(name, { mode: "number" });
const day = (name: string) => date(name, { mode: "string" });
const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();

export const members = pgTable("members", {
  subject: text("subject").primaryKey(),
  name: text("name").notNull(),
  currency: text("currency").notNull().default("EUR"),
  timezone: text("timezone").notNull().default("Europe/Lisbon"),
  monthStart: jsonb("month_start")
    .$type<SobraMonthStart>()
    .notNull()
    .default({ kind: "day", day: 1 }),
  shareLeft: boolean("share_left").notNull().default(true),
  pushBudgets: boolean("push_budgets").notNull().default(true),
  pushBills: boolean("push_bills").notNull().default(true),
  pushBanks: boolean("push_banks").notNull().default(true),
  createdAt: createdAt(),
});

const owner = () =>
  text("subject")
    .notNull()
    .references(() => members.subject, { onDelete: "cascade" });

export const connections = pgTable(
  "connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    bank: text("bank").notNull(),
    country: text("country").notNull(),
    logoUrl: text("logo_url"),
    /** AES-256-GCM, `iv.tag.ciphertext`. */
    session: text("session").notNull(),
    status: text("status", { enum: ["active", "expired", "failing"] })
      .notNull()
      .default("active"),
    accessUntil: at("access_until"),
    syncedAt: at("synced_at"),
    nextSyncAt: at("next_sync_at").notNull().defaultNow(),
    syncingSince: at("syncing_since"),
    failures: integer("failures").notNull().default(0),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [
    index("connections_subject").on(t.subject),
    index("connections_due").on(t.nextSyncAt),
  ],
);

/** One bank sign-in under way. Only the hash of its state is kept. */
export const links = pgTable("links", {
  stateHash: text("state_hash").primaryKey(),
  subject: owner(),
  bank: text("bank").notNull(),
  country: text("country").notNull(),
  logoUrl: text("logo_url"),
  accessUntil: at("access_until").notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: createdAt(),
});

/** A member's sign-in at the bank provider, for the owner to share with. */
export const bankAccess = pgTable("bank_access", {
  subject: owner().primaryKey(),
  email: text("email").notNull(),
  askedAt: at("asked_at").notNull().defaultNow(),
  sharedAt: at("shared_at"),
});

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    connectionId: uuid("connection_id").references(() => connections.id, {
      onDelete: "set null",
    }),
    /** Changes with every consent; `identity` is what survives a renewal. */
    providerRef: text("provider_ref"),
    identity: text("identity"),
    name: text("name").notNull(),
    currency: text("currency").notNull(),
    balanceMinor: money("balance_minor"),
    balanceAt: at("balance_at"),
    shared: boolean("shared").notNull().default(false),
    hidden: boolean("hidden").notNull().default(false),
    backfilledAt: at("backfilled_at"),
    /** Last day the bank has answered for in full. */
    syncedThrough: day("synced_through"),
    fetchDay: day("fetch_day"),
    fetches: integer("fetches").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index("accounts_subject").on(t.subject),
    uniqueIndex("accounts_identity").on(t.subject, t.identity),
  ],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["spending", "income"] })
      .notNull()
      .default("spending"),
    origin: text("origin", { enum: ["default", "ai", "user"] })
      .notNull()
      .default("user"),
    /** What belongs here, in words the decision model reads. */
    hint: text("hint"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("categories_name").on(t.subject, sql`lower(${t.name})`)],
);

/** What a member's shops are called and where they belong. */
export const shops = pgTable(
  "shops",
  {
    subject: owner(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    /** `user` is final: no model overwrites it. */
    source: text("source", { enum: ["ai", "user"] }).notNull(),
    confidence: real("confidence"),
    /** The model could not place it, so it waits for a person. */
    unsure: boolean("unsure").notNull().default(false),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.subject, t.key] })],
);

export const recurring = pgTable(
  "recurring",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    name: text("name").notNull(),
    direction: text("direction", { enum: ["out", "in"] }).notNull(),
    amountMinor: money("amount_minor").notNull(),
    /** The day the member set the amount: only later payments change it. */
    pricedOn: day("priced_on"),
    currency: text("currency").notNull(),
    cadence: text("cadence", {
      enum: ["weekly", "monthly", "quarterly", "yearly"],
    }).notNull(),
    anchorDate: day("anchor_date").notNull(),
    endDate: day("end_date"),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    accountId: uuid("account_id").references(() => accounts.id, {
      onDelete: "set null",
    }),
    /** The shop key it bills as; learned from the first match. */
    shopKey: text("shop_key"),
    status: text("status", {
      enum: ["active", "paused", "suggested", "dismissed"],
    }).notNull(),
    found: boolean("found").notNull().default(false),
    salary: boolean("salary").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("recurring_subject").on(t.subject)],
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    origin: text("origin", { enum: ["bank", "manual"] }).notNull(),
    state: text("state", { enum: ["pending", "booked", "void"] }).notNull(),
    date: day("date").notNull(),
    amountMinor: money("amount_minor").notNull(),
    currency: text("currency").notNull(),
    baseMinor: money("base_minor"),
    shop: text("shop").notNull(),
    shopKey: text("shop_key").notNull(),
    /** The member chose the name, so the bank's no longer replaces it. */
    renamed: boolean("renamed").notNull().default(false),
    detail: text("detail").notNull(),
    providerId: text("provider_id"),
    contentKey: text("content_key").notNull(),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    categorySource: text("category_source", { enum: ["shop", "ai", "user"] }),
    toCheck: boolean("to_check").notNull().default(false),
    excluded: boolean("excluded").notNull().default(false),
    /** Shared by both halves of a move between the member's own accounts. */
    transferId: uuid("transfer_id"),
    recurringId: uuid("recurring_id").references(() => recurring.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("payments_subject_date").on(t.subject, t.date),
    index("payments_account_date").on(t.accountId, t.date),
    index("payments_shop").on(t.subject, t.shopKey),
    uniqueIndex("payments_content").on(t.accountId, t.contentKey),
  ],
);

export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    name: text("name").notNull(),
    limitMinor: money("limit_minor").notNull(),
    rollover: text("rollover", { enum: ["none", "surplus", "both"] })
      .notNull()
      .default("none"),
    /** Carry-over is worked out from here; a change of terms moves it. */
    startDate: day("start_date").notNull(),
    /** What had been carried up to `startDate`, under the terms before. */
    openingMinor: money("opening_minor").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("budgets_subject").on(t.subject)],
);

/** The primary key keeps a category in one budget, so no payment counts twice. */
export const budgetCategories = pgTable("budget_categories", {
  categoryId: uuid("category_id")
    .primaryKey()
    .references(() => categories.id, { onDelete: "cascade" }),
  budgetId: uuid("budget_id")
    .notNull()
    .references(() => budgets.id, { onDelete: "cascade" }),
});

export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    key: text("key").notNull(),
    kind: text("kind").notNull(),
    severity: integer("severity").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    href: text("href").notNull(),
    readAt: at("read_at"),
    resolvedAt: at("resolved_at"),
    /** The severity last pushed: a worse one pushes again, the same never does. */
    pushedSeverity: integer("pushed_severity").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("alerts_key").on(t.subject, t.key)],
);

export const pushDevices = pgTable(
  "push_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subject: owner(),
    platform: text("platform", { enum: ["ios", "android", "web"] }).notNull(),
    /** The device token, or a browser's endpoint. */
    address: text("address").notNull(),
    environment: text("environment", { enum: ["development", "production"] }),
    keys: jsonb("keys").$type<{ p256dh: string; auth: string }>(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("push_devices_address").on(t.address),
    index("push_devices_subject").on(t.subject),
  ],
);

/** One row per attempt, so a push that never arrived can be explained. */
export const pushDeliveries = pgTable("push_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  alertId: uuid("alert_id")
    .notNull()
    .references(() => alerts.id, { onDelete: "cascade" }),
  platform: text("platform").notNull(),
  severity: integer("severity").notNull(),
  outcome: text("outcome", { enum: ["sent", "gone", "failed"] }).notNull(),
  detail: text("detail"),
  createdAt: createdAt(),
});

/** Units of `currency` for one euro on `date`, from the ECB. */
export const rates = pgTable(
  "rates",
  {
    date: day("date").notNull(),
    currency: text("currency").notNull(),
    perEuro: numeric("per_euro", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.date, t.currency] })],
);

export type MemberRow = typeof members.$inferSelect;
export type ConnectionRow = typeof connections.$inferSelect;
export type AccountRow = typeof accounts.$inferSelect;
export type CategoryRow = typeof categories.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type RecurringRow = typeof recurring.$inferSelect;
export type BudgetRow = typeof budgets.$inferSelect;
export type AlertRow = typeof alerts.$inferSelect;
export type PushDeviceRow = typeof pushDevices.$inferSelect;
