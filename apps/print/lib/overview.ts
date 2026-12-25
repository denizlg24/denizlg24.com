import "server-only";

import { and, asc, desc, eq, inArray } from "drizzle-orm";

import { db } from "@/db";
import {
  documents,
  type JobRow,
  jobs,
  members,
  type PrinterRow,
  printers,
} from "@/db/schema";
import type { Job, Overview, Printer } from "@/lib/contract";
import type { Viewer } from "@/lib/viewer";

const HISTORY = 20;

function asPrinter(
  row: PrinterRow,
  addedBy: string | null,
  viewer: Viewer,
): Printer {
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    address: new URL(row.uri).hostname,
    online: row.online,
    paused: row.paused,
    ...row.status,
    color: row.capabilities.color,
    doubleSided: row.capabilities.doubleSided,
    papers: row.capabilities.papers,
    addedBy,
    canManage: canManage(row, viewer),
  };
}

/** Whoever set a printer up, or the owner. */
export function canManage(row: PrinterRow, viewer: Viewer): boolean {
  return viewer.owner || row.addedBy === viewer.subject;
}

const jobColumns = {
  job: jobs,
  person: members.name,
  documentName: documents.name,
  documentPages: documents.pages,
};

function asJob(
  {
    job,
    person,
    documentName,
    documentPages,
  }: {
    job: JobRow;
    person: string;
    documentName: string | null;
    documentPages: number | null;
  },
  viewer: Viewer,
): Job {
  const mine = job.owner === viewer.subject;
  return {
    id: job.id,
    printerId: job.printerId,
    title: mine ? job.title : null,
    person,
    mine,
    canCancel: mine || viewer.owner,
    pages: job.pages,
    copies: job.options.copies,
    status: job.status,
    cancelling: job.cancelRequested,
    error: job.error,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    document:
      mine && job.documentId && documentName !== null && documentPages !== null
        ? { id: job.documentId, name: documentName, pages: documentPages }
        : null,
  };
}

export async function readOverview(viewer: Viewer): Promise<Overview> {
  const select = () =>
    db
      .select(jobColumns)
      .from(jobs)
      .innerJoin(members, eq(members.subject, jobs.owner))
      .leftJoin(documents, eq(documents.id, jobs.documentId));
  const [printerRows, queue, history] = await Promise.all([
    db
      .select({ printer: printers, addedBy: members.name })
      .from(printers)
      .leftJoin(members, eq(members.subject, printers.addedBy))
      .orderBy(asc(printers.createdAt)),
    select()
      .where(inArray(jobs.status, ["queued", "sending", "printing"]))
      .orderBy(asc(jobs.createdAt)),
    select()
      .where(
        and(
          eq(jobs.owner, viewer.subject),
          inArray(jobs.status, ["done", "failed", "cancelled"]),
        ),
      )
      .orderBy(desc(jobs.createdAt))
      .limit(HISTORY),
  ]);
  return {
    printers: printerRows.map(({ printer, addedBy }) =>
      asPrinter(printer, addedBy, viewer),
    ),
    queue: queue.map((row) => asJob(row, viewer)),
    history: history.map((row) => asJob(row, viewer)),
  };
}
