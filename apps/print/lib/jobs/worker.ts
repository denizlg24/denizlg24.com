import "server-only";

import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";

import { db } from "@/db";
import {
  documents,
  type JobRow,
  jobs,
  members,
  type PrinterRow,
  printers,
} from "@/db/schema";
import type { JobStatus } from "@/lib/contract";
import { DocumentError } from "@/lib/documents/convert";
import { type RenderedJob, renderJob } from "@/lib/documents/render";
import {
  cancelRemoteJob,
  getJobState,
  getPrinter,
  IppError,
  PrinterUnreachableError,
  printJob,
} from "@/lib/ipp/client";
import { describePrinter } from "@/lib/printers/capabilities";
import { findPrinters } from "@/lib/printers/discovery";
import { isWatched } from "./watching";

/**
 * Feeds each printer one job at a time. Postgres holds the queue, so it
 * survives a restart; a lease on the printer keeps the two processes that
 * overlap during a deployment from both printing the same page.
 */
const WORKER = crypto.randomUUID();
const TICK_MS = 2_000;
const LEASE_SECONDS = 45;
const HEARTBEAT_MS = 15_000;
const RETRY_SECONDS = 15;
const STATUS_MS = 20_000;
const SEARCH_MS = 5 * 60_000;
/** A printer silent this long has lost the job it was given. */
const LOST_MS = 15 * 60_000;
const CLEANUP_MS = 60 * 60_000;

const INTERRUPTED =
  "This was interrupted while it was being sent. Check the printer before you try again, in case some of it came out.";

const ACTIVE: JobStatus[] = ["sending", "printing"];
const seconds = (count: number) => sql`now() + make_interval(secs => ${count})`;

async function takeLease(printer: string): Promise<PrinterRow | null> {
  const [row] = await db
    .update(printers)
    .set({ leaseOwner: WORKER, leaseUntil: seconds(LEASE_SECONDS) })
    .where(
      and(
        eq(printers.id, printer),
        or(
          eq(printers.leaseOwner, WORKER),
          isNull(printers.leaseUntil),
          lt(printers.leaseUntil, sql`now()`),
        ),
      ),
    )
    .returning();
  return row ?? null;
}

async function finish(
  id: string,
  status: Extract<JobStatus, "done" | "failed" | "cancelled">,
  error: string | null = null,
) {
  await db
    .update(jobs)
    .set({ status, error, finishedAt: new Date() })
    .where(eq(jobs.id, id));
}

/** Leaves it in the queue, in its place, for another attempt. */
async function postpone(id: string) {
  await db
    .update(jobs)
    .set({ status: "queued", nextAttemptAt: seconds(RETRY_SECONDS) })
    .where(eq(jobs.id, id));
}

/** Reads the printer's state; false when it does not answer. */
export async function refreshPrinter(printer: PrinterRow): Promise<boolean> {
  try {
    const { model, capabilities, status } = describePrinter(
      await getPrinter(printer.uri),
    );
    await db
      .update(printers)
      .set({
        model,
        capabilities,
        status,
        online: true,
        lastSeenAt: new Date(),
      })
      .where(eq(printers.id, printer.id));
    return true;
  } catch {
    await db
      .update(printers)
      .set({ online: false })
      .where(eq(printers.id, printer.id));
    return false;
  }
}

let searchedAt = 0;

/** A router hands out new addresses; the printer's own id finds it again. */
async function findAgain() {
  if (Date.now() - searchedAt < SEARCH_MS) return;
  searchedAt = Date.now();
  const lost = await db.query.printers.findMany({
    where: eq(printers.online, false),
  });
  if (!lost.some(({ uuid }) => uuid)) return;
  for (const found of await findPrinters()) {
    const printer = lost.find(({ uuid }) => uuid && uuid === found.uuid);
    if (!printer || printer.uri === found.uri) continue;
    await db
      .update(printers)
      .set({ uri: found.uri, online: true, lastSeenAt: new Date() })
      .where(eq(printers.id, printer.id));
  }
}

async function follow(printer: PrinterRow, job: JobRow) {
  // Only a process that died leaves a job here without the printer's number.
  if (job.status === "sending" || job.remoteId === null) {
    await finish(job.id, "failed", INTERRUPTED);
    return;
  }
  try {
    if (job.cancelRequested) {
      await cancelRemoteJob(printer.uri, job.remoteId, "print").catch(
        (error: unknown) => {
          // It refuses once the last page is out.
          if (!(error instanceof IppError)) throw error;
        },
      );
    }
    const state = await getJobState(printer.uri, job.remoteId);
    if (state === "done") await finish(job.id, "done");
    if (state === "cancelled") {
      await finish(
        job.id,
        "cancelled",
        job.cancelRequested ? null : "Cancelled on the printer itself.",
      );
    }
    if (state === "aborted") {
      await finish(
        job.id,
        "failed",
        "The printer gave up on this one. Its own screen may say why.",
      );
    }
  } catch (error) {
    if (error instanceof IppError && error.missing) {
      // Some printers forget a job the moment it is out.
      await finish(job.id, job.cancelRequested ? "cancelled" : "done");
    } else if (Date.now() - printer.lastSeenAt.getTime() > LOST_MS) {
      await finish(
        job.id,
        "failed",
        "We lost contact with the printer. Check it before you try again, in case some of it came out.",
      );
    }
  }
}

async function send(printer: PrinterRow, job: JobRow) {
  const document = job.documentId
    ? await db.query.documents.findFirst({
        where: eq(documents.id, job.documentId),
      })
    : undefined;
  if (!document) {
    await finish(job.id, "failed", "The document is no longer here.");
    return;
  }
  let rendered: RenderedJob;
  try {
    rendered = await renderJob(document, job.options, printer.capabilities);
  } catch (error) {
    console.error("[print] could not render a job", error);
    await finish(
      job.id,
      "failed",
      error instanceof DocumentError
        ? error.message
        : "We couldn’t prepare this for the printer.",
    );
    return;
  }
  // It may have been cancelled, or the printer paused, while it was rendered.
  const [claimed] = await db
    .update(jobs)
    .set({ status: "sending" })
    .where(
      and(
        eq(jobs.id, job.id),
        eq(jobs.status, "queued"),
        exists(
          db
            .select({ id: printers.id })
            .from(printers)
            .where(
              and(
                eq(printers.id, printer.id),
                eq(printers.leaseOwner, WORKER),
                eq(printers.paused, false),
              ),
            ),
        ),
      ),
    )
    .returning({ id: jobs.id });
  if (!claimed) return;

  const member = await db.query.members.findFirst({
    where: eq(members.subject, job.owner),
  });
  try {
    const remoteId = await printJob(printer.uri, {
      person: member?.name ?? "Family",
      ...rendered,
    });
    await db
      .update(jobs)
      .set({ status: "printing", remoteId })
      .where(eq(jobs.id, job.id));
  } catch (error) {
    if (error instanceof PrinterUnreachableError) {
      await postpone(job.id);
    } else if (error instanceof IppError && error.retryable) {
      await postpone(job.id);
    } else if (error instanceof IppError) {
      console.error("[print] the printer refused a job", error);
      await finish(
        job.id,
        "failed",
        error.unreadable
          ? "The printer couldn’t read this document."
          : "The printer refused this one.",
      );
    } else {
      console.error("[print] lost a job while sending", error);
      await finish(job.id, "failed", INTERRUPTED);
    }
  }
}

async function serve(printer: PrinterRow) {
  const active = await db.query.jobs.findFirst({
    where: and(eq(jobs.printerId, printer.id), inArray(jobs.status, ACTIVE)),
  });
  if (active) return follow(printer, active);
  if (printer.paused) return;
  const next = await db.query.jobs.findFirst({
    where: and(eq(jobs.printerId, printer.id), eq(jobs.status, "queued")),
    orderBy: asc(jobs.createdAt),
  });
  if (!next || next.nextAttemptAt > new Date()) return;
  if (await refreshPrinter(printer)) return send(printer, next);
  await postpone(next.id);
  await findAgain();
}

const busy = new Set<string>();

async function run(id: string) {
  if (busy.has(id)) return;
  busy.add(id);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  try {
    const printer = await takeLease(id);
    if (!printer) return;
    heartbeat = setInterval(() => {
      takeLease(id).catch((error: unknown) =>
        console.error("[print] could not keep a lease", error),
      );
    }, HEARTBEAT_MS);
    await serve(printer);
  } catch (error) {
    console.error("[print] a printer's turn failed", error);
  } finally {
    clearInterval(heartbeat);
    busy.delete(id);
  }
}

let statusAt = 0;

async function refreshStatuses(withWork: ReadonlySet<string>) {
  if (Date.now() - statusAt < STATUS_MS) return;
  statusAt = Date.now();
  const all = await db.query.printers.findMany();
  const wanted = isWatched() ? all : all.filter(({ id }) => withWork.has(id));
  const answered = await Promise.all(wanted.map(refreshPrinter));
  if (answered.includes(false)) await findAgain();
}

let cleanedAt = 0;

/** Documents go after a week, or a day if they were never printed. */
async function cleanUp() {
  if (Date.now() - cleanedAt < CLEANUP_MS) return;
  cleanedAt = Date.now();
  await db.execute(sql`
    delete from documents d
    where (d.created_at < now() - interval '1 day'
        and not exists (select 1 from jobs j where j.document_id = d.id))
      or (d.created_at < now() - interval '7 days'
        and not exists (
          select 1 from jobs j where j.document_id = d.id
            and (j.status in ('queued', 'sending', 'printing')
              or j.created_at > now() - interval '7 days')))
  `);
  await db.execute(
    sql`delete from jobs where finished_at < now() - interval '90 days'`,
  );
}

async function tick() {
  const waiting = await db
    .selectDistinct({ id: jobs.printerId })
    .from(jobs)
    .where(inArray(jobs.status, ["queued", ...ACTIVE]));
  const ids = new Set(waiting.map(({ id }) => id));
  // Not awaited: a printer taking a long document must not hold up the others.
  for (const id of ids) void run(id);
  await refreshStatuses(ids);
  await cleanUp();
}

export function startWorker(): void {
  const loop = async () => {
    try {
      await tick();
    } catch (error) {
      console.error("[print] the queue could not be read", error);
    }
    setTimeout(loop, TICK_MS);
  };
  void loop();
}
