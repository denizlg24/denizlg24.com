import { z } from "zod";

/** What the browser and the server agree on. */

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_COPIES = 50;

export const paperSchema = z.enum(["a4", "a5", "a3", "letter", "photo"]);
export type Paper = z.infer<typeof paperSchema>;

export const PAPERS: Record<
  Paper,
  { label: string; keyword: string; width: number; height: number }
> = {
  a4: { label: "A4", keyword: "iso_a4_210x297mm", width: 210, height: 297 },
  a5: { label: "A5", keyword: "iso_a5_148x210mm", width: 148, height: 210 },
  a3: { label: "A3", keyword: "iso_a3_297x420mm", width: 297, height: 420 },
  letter: {
    label: "US Letter",
    keyword: "na_letter_8.5x11in",
    width: 215.9,
    height: 279.4,
  },
  photo: {
    label: "Photo, 10 × 15 cm",
    keyword: "na_index-4x6_4x6in",
    width: 101.6,
    height: 152.4,
  },
};

export const jobStatusSchema = z.enum([
  "queued",
  "sending",
  "printing",
  "done",
  "failed",
  "cancelled",
]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const jobOptionsSchema = z.object({
  copies: z.number().int().min(1).max(MAX_COPIES),
  color: z.boolean(),
  doubleSided: z.boolean(),
  paper: paperSchema,
  /** "1-3, 5"; null prints everything. */
  pages: z.string().max(200).nullable(),
});
export type JobOptions = z.infer<typeof jobOptionsSchema>;

export const createJobSchema = z.object({
  documentId: z.uuid(),
  printerId: z.uuid(),
  options: jobOptionsSchema,
});
export type CreateJobInput = z.infer<typeof createJobSchema>;

export const documentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  pages: z.number().int().positive(),
});
export type PrintDocument = z.infer<typeof documentSchema>;

export const printerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  model: z.string().nullable(),
  address: z.string(),
  online: z.boolean(),
  paused: z.boolean(),
  /** In words, such as "Out of paper". The first ones stop it printing. */
  problems: z.array(z.string()),
  warnings: z.array(z.string()),
  supplies: z.array(z.object({ name: z.string(), level: z.number() })),
  color: z.boolean(),
  doubleSided: z.boolean(),
  papers: z.array(paperSchema),
  addedBy: z.string().nullable(),
  canManage: z.boolean(),
});
export type Printer = z.infer<typeof printerSchema>;

export const jobSchema = z.object({
  id: z.uuid(),
  printerId: z.uuid(),
  /** Null for someone else's document: its name is theirs. */
  title: z.string().nullable(),
  person: z.string(),
  mine: z.boolean(),
  canCancel: z.boolean(),
  pages: z.number().int(),
  copies: z.number().int(),
  status: jobStatusSchema,
  cancelling: z.boolean(),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** Set while the document is kept, so it can be printed again. */
  document: documentSchema.nullable(),
});
export type Job = z.infer<typeof jobSchema>;

export const overviewSchema = z.object({
  printers: z.array(printerSchema),
  queue: z.array(jobSchema),
  /** The viewer's own finished jobs. */
  history: z.array(jobSchema),
});
export type Overview = z.infer<typeof overviewSchema>;

export const errorSchema = z.object({ error: z.string() });

export type ActionResult<T = null> =
  | { ok: true; value: T }
  | { ok: false; error: string };
