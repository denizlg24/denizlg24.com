import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { CredentialProvider } from "@/lib/ai/providers";
import type { CreditDetails, CreditKind } from "@/lib/billing/types";
import type { Diagnostic } from "@/lib/compile/types";
import type { Role } from "@/lib/project/roles";
import type { TemplateId } from "@/lib/templates";

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) =>
    Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) => new Uint8Array(value),
});

const at = (name: string) => timestamp(name, { withTimezone: true });

export const people = pgTable("people", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  template: text("template").$type<TemplateId>().notNull(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => people.id),
  /** The last sequence number handed out in this project's log. */
  head: bigint("head", { mode: "number" }).notNull().default(0),
  editedAt: at("edited_at").notNull().defaultNow(),
  editedBy: text("edited_by"),
  archivedAt: at("archived_at"),
  /** Kept to start others from, and listed apart from the work itself. */
  isTemplate: boolean("is_template").notNull().default(false),
  createdAt: at("created_at").notNull().defaultNow(),
});

/** The compacted state: every update up to and including `seq`. */
export const snapshots = pgTable("snapshots", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  state: bytea("state").notNull(),
});

export const updates = pgTable(
  "updates",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    body: bytea("body").notNull(),
    authorId: text("author_id").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.seq] })],
);

export const members = pgTable(
  "members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    personId: text("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    role: text("role").$type<Role>().notNull(),
    openedAt: at("opened_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.personId] }),
    index("members_person_idx").on(table.personId),
  ],
);

export const invites = pgTable(
  "invites",
  {
    token: text("token").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    role: text("role").$type<Exclude<Role, "owner">>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("invites_role_idx").on(table.projectId, table.role)],
);

export const assets = pgTable(
  "assets",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sha: text("sha").notNull(),
    size: integer("size").notNull(),
    body: bytea("body").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.sha] })],
);

export const builds = pgTable(
  "builds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Hash of everything that went in, so an unchanged project is not set twice. */
    inputHash: text("input_hash").notNull(),
    ok: boolean("ok").notNull(),
    pages: integer("pages").notNull().default(0),
    pdf: bytea("pdf"),
    synctex: bytea("synctex"),
    log: text("log").notNull(),
    diagnostics: jsonb("diagnostics").$type<Diagnostic[]>().notNull(),
    personId: text("person_id").notNull(),
    ms: integer("ms").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [index("builds_project_idx").on(table.projectId, table.createdAt)],
);

export const versions = pgTable(
  "versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    label: text("label"),
    /** Gzipped JSON manifest of the project's files. */
    manifest: bytea("manifest").notNull(),
    authors: text("authors").array().notNull().default(sql`'{}'::text[]`),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("versions_project_idx").on(table.projectId, table.createdAt),
  ],
);

/** One-time decisions two people could otherwise both take. */
export const claims = pgTable(
  "claims",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    holder: text("holder").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.key] })],
);

/** Thousandths of a credit. The ledger below says how it came to be this. */
export const creditAccounts = pgTable("credit_accounts", {
  personId: text("person_id")
    .primaryKey()
    .references(() => people.id),
  balance: bigint("balance", { mode: "number" }).notNull().default(0),
  /** Their customer at Stripe, once they have opened a checkout. */
  customerId: text("customer_id").unique(),
  createdAt: at("created_at").notNull().defaultNow(),
});

/** Set aside while a model answers, so two answers cannot spend the same. */
export const creditHolds = pgTable(
  "credit_holds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    amount: bigint("amount", { mode: "number" }).notNull(),
    expiresAt: at("expires_at").notNull(),
  },
  (table) => [index("credit_holds_person_idx").on(table.personId)],
);

/** One row for each payment and refund, and one a day for each kind of use. */
export const creditEntries = pgTable(
  "credit_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    kind: text("kind").$type<CreditKind>().notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    /** What makes it happen only once, however often Stripe says so. */
    ref: text("ref").notNull().unique(),
    /** The checkout session a payment or refund belongs to. */
    orderId: text("order_id"),
    details: jsonb("details").$type<CreditDetails>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("credit_entries_person_idx").on(table.personId, table.createdAt),
    index("credit_entries_order_idx").on(table.orderId),
  ],
);

export const credentials = pgTable(
  "credentials",
  {
    personId: text("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    provider: text("provider").$type<CredentialProvider>().notNull(),
    sealed: text("sealed").notNull(),
    hint: text("hint").notNull(),
    checkedAt: at("checked_at").notNull().defaultNow(),
    /** Why the provider last refused the key; null while it works. */
    refusal: text("refusal"),
  },
  (table) => [primaryKey({ columns: [table.personId, table.provider] })],
);
