import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import type { JobOptions, JobStatus } from "@/lib/contract";
import type { Capabilities, PrinterStatus } from "@/lib/printers/capabilities";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});
const at = (name: string) => timestamp(name, { withTimezone: true });

export const members = pgTable("members", {
  subject: text("subject").primaryKey(),
  name: text("name").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const printers = pgTable("printers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  uri: text("uri").notNull().unique(),
  /** The printer's own id, which finds it again when its address changes. */
  uuid: text("uuid").unique(),
  model: text("model"),
  capabilities: jsonb("capabilities").$type<Capabilities>().notNull(),
  status: jsonb("status").$type<PrinterStatus>().notNull(),
  online: boolean("online").notNull().default(true),
  paused: boolean("paused").notNull().default(false),
  addedBy: text("added_by").references(() => members.subject, {
    onDelete: "set null",
  }),
  createdAt: at("created_at").notNull().defaultNow(),
  lastSeenAt: at("last_seen_at").notNull().defaultNow(),
  /** The one process feeding this printer; two overlap during a deployment. */
  leaseOwner: uuid("lease_owner"),
  leaseUntil: at("lease_until"),
});

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    owner: text("owner")
      .notNull()
      .references(() => members.subject, { onDelete: "cascade" }),
    name: text("name").notNull(),
    pages: integer("pages").notNull(),
    landscape: boolean("landscape").notNull(),
    pdf: bytea("pdf").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [index("documents_created_idx").on(table.createdAt)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    printerId: uuid("printer_id")
      .notNull()
      .references(() => printers.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    owner: text("owner")
      .notNull()
      .references(() => members.subject, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** Pages of the document that get printed, before copies. */
    pages: integer("pages").notNull(),
    options: jsonb("options").$type<JobOptions>().notNull(),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    remoteId: integer("remote_id"),
    error: text("error"),
    createdAt: at("created_at").notNull().defaultNow(),
    nextAttemptAt: at("next_attempt_at").notNull().defaultNow(),
    finishedAt: at("finished_at"),
  },
  (table) => [
    index("jobs_printer_status_idx").on(
      table.printerId,
      table.status,
      table.createdAt,
    ),
    index("jobs_created_idx").on(table.createdAt),
  ],
);

export type MemberRow = typeof members.$inferSelect;
export type PrinterRow = typeof printers.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;
