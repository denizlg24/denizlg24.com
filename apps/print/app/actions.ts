"use server";

import { and, eq, inArray } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";

import { db } from "@/db";
import { documents, jobs, type PrinterRow, printers } from "@/db/schema";
import { printerNetwork } from "@/lib/config";
import {
  type ActionResult,
  type CreateJobInput,
  createJobSchema,
} from "@/lib/contract";
import { DocumentError, toPdf } from "@/lib/documents/convert";
import { canManage } from "@/lib/overview";
import { parsePages } from "@/lib/pages";
import { formatFor } from "@/lib/printers/capabilities";
import {
  type FoundPrinter,
  findPrinters,
  identify,
} from "@/lib/printers/discovery";
import { parsePrinterAddress } from "@/lib/printers/network";
import { requireSubject, requireViewer, saveName } from "@/lib/viewer";

const nameSchema = z.string().trim().min(1).max(60);
const fail = (error: string) => ({ ok: false, error }) as const;
const done = { ok: true, value: null } as const;

export async function setName(
  next: string,
  _: string | null,
  form: FormData,
): Promise<string | null> {
  const subject = await requireSubject("/welcome");
  const name = nameSchema.safeParse(form.get("name"));
  if (!name.success) return "Type a name of up to 60 letters.";
  await saveName(subject, name.data);
  redirect(/^\/(?![/\\])/.test(next) ? next : "/");
}

export async function createJob(input: CreateJobInput): Promise<ActionResult> {
  const viewer = await requireViewer("/");
  const parsed = createJobSchema.safeParse(input);
  if (!parsed.success) return fail("Check the settings and try again.");
  const { documentId, printerId, options } = parsed.data;
  const [[document], printer] = await Promise.all([
    db
      .select({ name: documents.name, pages: documents.pages })
      .from(documents)
      .where(
        and(eq(documents.id, documentId), eq(documents.owner, viewer.subject)),
      ),
    db.query.printers.findFirst({ where: eq(printers.id, printerId) }),
  ]);
  if (!document) return fail("That document is no longer here. Add it again.");
  if (!printer) return fail("That printer has been removed. Pick another.");
  if (!printer.capabilities.papers.includes(options.paper)) {
    return fail("That printer doesn’t take this paper. Pick another size.");
  }
  const pages = options.pages?.trim() || null;
  const chosen = pages ? parsePages(pages, document.pages) : null;
  if (pages && !chosen) {
    return fail(`Pages should look like 1-3, 5, up to ${document.pages}.`);
  }
  await db.insert(jobs).values({
    printerId,
    documentId,
    owner: viewer.subject,
    title: document.name,
    pages: chosen?.length ?? document.pages,
    options: { ...options, pages },
  });
  return done;
}

export async function cancelJob(id: string): Promise<ActionResult> {
  const viewer = await requireViewer("/");
  if (!z.uuid().safeParse(id).success) return fail("Unknown job.");
  const mine = and(
    eq(jobs.id, id),
    viewer.owner ? undefined : eq(jobs.owner, viewer.subject),
  );
  const [waiting] = await db
    .update(jobs)
    .set({ status: "cancelled", finishedAt: new Date() })
    .where(and(mine, eq(jobs.status, "queued")))
    .returning({ id: jobs.id });
  if (waiting) return done;
  const [printing] = await db
    .update(jobs)
    .set({ cancelRequested: true })
    .where(and(mine, inArray(jobs.status, ["sending", "printing"])))
    .returning({ id: jobs.id });
  return printing ? done : fail("It had already finished.");
}

export interface PrinterSuggestion {
  address: string;
  model: string;
  added: boolean;
}

export async function searchPrinters(): Promise<
  ActionResult<PrinterSuggestion[]>
> {
  await requireViewer("/printers");
  try {
    const [found, known] = await Promise.all([
      findPrinters(),
      db.select({ uuid: printers.uuid, uri: printers.uri }).from(printers),
    ]);
    return {
      ok: true,
      value: found.map(({ host, uri, uuid, model }) => ({
        address: host,
        model: model ?? "Printer",
        added: known.some(
          (printer) =>
            printer.uri === uri || (uuid !== null && printer.uuid === uuid),
        ),
      })),
    };
  } catch (error) {
    console.error("[print] the search for printers failed", error);
    return fail("We couldn’t search the home network just now.");
  }
}

export async function addPrinter(
  address: string,
  name: string,
): Promise<ActionResult> {
  const viewer = await requireViewer("/printers");
  const at = parsePrinterAddress(address, printerNetwork());
  if (!at) {
    return fail(
      `That isn’t an address on the home network. It should be like ${printerNetwork().replace(/\d+\/\d+$/, "40")}.`,
    );
  }
  const label = nameSchema.safeParse(name);
  if (!label.success) return fail("Give the printer a name.");
  const found: FoundPrinter | null = await identify(at.host, at.port);
  if (!found) {
    return fail(
      "Nothing at that address answered as a printer. Check it is switched on and connected to the home network.",
    );
  }
  if (!formatFor(found.capabilities)) {
    return fail("This printer is too old for us to print to it directly.");
  }
  const [added] = await db
    .insert(printers)
    .values({
      name: label.data,
      uri: found.uri,
      uuid: found.uuid,
      model: found.model,
      capabilities: found.capabilities,
      status: found.status,
      addedBy: viewer.subject,
    })
    .onConflictDoNothing()
    .returning({ id: printers.id });
  return added ? done : fail("That printer is already set up.");
}

async function managed(id: string): Promise<PrinterRow | null> {
  const viewer = await requireViewer("/printers");
  if (!z.uuid().safeParse(id).success) return null;
  const printer = await db.query.printers.findFirst({
    where: eq(printers.id, id),
  });
  return printer && canManage(printer, viewer) ? printer : null;
}

const NOT_YOURS = "Only the person who added this printer can change it.";

export async function renamePrinter(
  id: string,
  name: string,
): Promise<ActionResult> {
  const label = nameSchema.safeParse(name);
  if (!label.success) return fail("Give the printer a name.");
  if (!(await managed(id))) return fail(NOT_YOURS);
  await db
    .update(printers)
    .set({ name: label.data })
    .where(eq(printers.id, id));
  return done;
}

export async function pausePrinter(
  id: string,
  paused: boolean,
): Promise<ActionResult> {
  if (!(await managed(id))) return fail(NOT_YOURS);
  await db.update(printers).set({ paused }).where(eq(printers.id, id));
  return done;
}

export async function removePrinter(id: string): Promise<ActionResult> {
  if (!(await managed(id))) return fail(NOT_YOURS);
  const active = await db.query.jobs.findFirst({
    columns: { id: true },
    where: and(
      eq(jobs.printerId, id),
      inArray(jobs.status, ["queued", "sending", "printing"]),
    ),
  });
  if (active) {
    return fail("Something is still waiting to print here. Cancel it first.");
  }
  await db.delete(printers).where(eq(printers.id, id));
  return done;
}

export async function printTestPage(id: string): Promise<ActionResult> {
  const viewer = await requireViewer("/printers");
  if (!z.uuid().safeParse(id).success) return fail("Unknown printer.");
  const printer = await db.query.printers.findFirst({
    where: eq(printers.id, id),
  });
  if (!printer) return fail("That printer has been removed.");
  try {
    const page = await toPdf(
      "test.txt",
      Buffer.from(
        `It works.\n\n${printer.name} is ready to use.\nSend something to it from print.denizlg24.com.\n`,
      ),
    );
    await db.transaction(async (tx) => {
      const [document] = await tx
        .insert(documents)
        .values({ owner: viewer.subject, name: "Test page", ...page })
        .returning({ id: documents.id });
      await tx.insert(jobs).values({
        printerId: id,
        documentId: document?.id,
        owner: viewer.subject,
        title: "Test page",
        pages: page.pages,
        options: {
          copies: 1,
          color: false,
          doubleSided: false,
          paper: printer.capabilities.papers[0] ?? "a4",
          pages: null,
        },
      });
    });
    return done;
  } catch (error) {
    return fail(
      error instanceof DocumentError
        ? error.message
        : "We couldn’t make a test page.",
    );
  }
}
