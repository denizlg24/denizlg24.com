"use client";

import { Check, CircleAlert, X } from "lucide-react";
import { useState, useTransition } from "react";

import { cancelJob } from "@/app/actions";
import type { Job, Overview, PrintDocument, Printer } from "@/lib/contract";
import { Button, Notice, PrinterDrawing } from "./ui";

const pagesOf = ({ pages, copies }: Job) =>
  [
    pages === 1 ? "1 page" : `${pages} pages`,
    ...(copies > 1 ? [`${copies} copies`] : []),
  ].join(", ");

/** What is happening to it, given its printer and what is ahead. */
function progress(job: Job, ahead: number, printer: Printer): string {
  if (job.cancelling) return "Cancelling…";
  const [problem] = printer.problems;
  if (job.status !== "queued") {
    if (!printer.online) return "The printer stopped answering";
    if (problem) return `${problem}. It carries on once that’s sorted`;
    return job.status === "sending" ? "Sending to the printer" : "Printing now";
  }
  if (printer.paused) return "Waiting, the printer is paused";
  if (!printer.online) return "Waiting for the printer to be switched on";
  if (ahead === 0) return "Next";
  return ahead === 1 ? "After 1 other" : `After ${ahead} others`;
}

export function Queue({
  overview: { queue, printers },
  onChange,
}: {
  overview: Overview;
  onChange: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (queue.length === 0) return null;

  const cancel = (id: string) =>
    startTransition(async () => {
      const result = await cancelJob(id).catch(() => null);
      setError(
        !result
          ? "We lost the connection. Try again."
          : result.ok
            ? null
            : result.error,
      );
      await onChange();
    });

  const busy = printers.filter(({ id }) =>
    queue.some(({ printerId }) => printerId === id),
  );
  return (
    <section className="grid gap-6">
      <h2 className="text-2xl font-semibold tracking-tight">In the queue</h2>
      {error ? <Notice>{error}</Notice> : null}
      {busy.map((printer) => (
        <div key={printer.id}>
          {printers.length > 1 ? (
            <h3 className="pb-2 font-medium">{printer.name}</h3>
          ) : null}
          <ol className="divide-y divide-line border-y border-line">
            {queue
              .filter(({ printerId }) => printerId === printer.id)
              .map((job, ahead) => (
                <li
                  key={job.id}
                  className="flex min-h-18 items-center gap-4 py-3"
                >
                  {job.status === "queued" ? (
                    <span className="w-11 shrink-0 text-center text-xl text-muted tabular-nums">
                      {ahead + 1}
                    </span>
                  ) : (
                    <PrinterDrawing
                      feeding={printer.online && printer.problems.length === 0}
                      className="w-11 shrink-0"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {job.title ?? `${job.person}’s document`}
                    </p>
                    <p className="text-[15px] text-muted">
                      {progress(job, ahead, printer)} · {pagesOf(job)}
                      {job.mine ? "" : ` · ${job.person}`}
                    </p>
                  </div>
                  {job.canCancel ? (
                    <Button
                      kind="quiet"
                      disabled={pending || job.cancelling}
                      onClick={() => cancel(job.id)}
                      aria-label={`Cancel ${job.title ?? `${job.person}’s document`}`}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </li>
              ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

const when = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export function History({
  overview: { history, printers },
  onPrintAgain,
}: {
  overview: Overview;
  onPrintAgain: (document: PrintDocument) => void;
}) {
  if (history.length === 0) return null;
  return (
    <section className="grid gap-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">
          What you’ve printed
        </h2>
        <p className="text-[15px] text-muted">
          Only you see this. Documents are kept for a week.
        </p>
      </div>
      <ul className="divide-y divide-line border-y border-line">
        {history.map((job) => {
          const printer = printers.find(({ id }) => id === job.printerId);
          const { document } = job;
          return (
            <li key={job.id} className="flex min-h-18 items-center gap-4 py-3">
              <span className="grid w-11 shrink-0 place-items-center">
                {job.status === "done" ? (
                  <Check className="size-5" aria-label="Printed" />
                ) : job.status === "failed" ? (
                  <CircleAlert className="size-5" aria-label="Didn’t print" />
                ) : (
                  <X className="size-5 text-muted" aria-label="Cancelled" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{job.title}</p>
                <p className="text-[15px] text-muted">
                  <time dateTime={job.createdAt} suppressHydrationWarning>
                    {when.format(new Date(job.createdAt))}
                  </time>
                  {printer ? ` · ${printer.name}` : ""} · {pagesOf(job)}
                </p>
                {job.error ? (
                  <p className="pt-1 text-[15px] font-medium">{job.error}</p>
                ) : null}
              </div>
              {document ? (
                <Button kind="quiet" onClick={() => onPrintAgain(document)}>
                  {job.status === "done" ? "Print again" : "Try again"}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
