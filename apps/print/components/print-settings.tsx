"use client";

import { ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";
import { useState, useTransition } from "react";

import { createJob } from "@/app/actions";
import {
  MAX_COPIES,
  PAPERS,
  type Paper,
  type PrintDocument,
  type Printer,
} from "@/lib/contract";
import { parsePages, sheetCount } from "@/lib/pages";
import { Button, inputClass, Notice } from "./ui";

const LAST_PRINTER = "print:last-printer";
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en")} ${count === 1 ? one : many}`;

function firstChoice(printers: readonly Printer[]): Printer | undefined {
  return (
    printers.find(
      ({ online, paused, problems }) =>
        online && !paused && problems.length === 0,
    ) ?? printers[0]
  );
}

/** Why pages will not come out at once, if they won't. */
function delay(printer: Printer): string | null {
  if (printer.paused) {
    return "This printer is paused. Your pages wait until someone resumes it.";
  }
  if (!printer.online) {
    return "This printer is switched off or asleep. Your pages come out once it’s back on.";
  }
  const [problem] = printer.problems;
  return problem ? `${problem}. Your pages come out once that’s sorted.` : null;
}

export function PrintSettings({
  documents,
  printers,
  onRemove,
  onAddFromDevice,
  onAddFromDrive,
  onClear,
  onSent,
}: {
  documents: PrintDocument[];
  printers: Printer[];
  onRemove: (id: string) => void;
  onAddFromDevice: () => void;
  onAddFromDrive: () => void;
  onClear: () => void;
  onSent: (message: string) => void;
}) {
  // Only ever mounted in the browser, once there is a document.
  const [printerId, setPrinterId] = useState(() =>
    localStorage.getItem(LAST_PRINTER),
  );
  const [copies, setCopies] = useState(1);
  const [wantsColor, setWantsColor] = useState(true);
  const [bothSides, setBothSides] = useState(false);
  const [wantedPaper, setWantedPaper] = useState<Paper>("a4");
  const [somePages, setSomePages] = useState(false);
  const [range, setRange] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const printer =
    printers.find(({ id }) => id === printerId) ?? firstChoice(printers);
  const [only] = documents;
  if (!printer || !only) return null;

  const single = documents.length === 1;
  const picked = single && somePages ? parsePages(range, only.pages) : null;
  const badRange = single && somePages && range.trim() !== "" && !picked;
  const incomplete = single && somePages && !picked;
  const color = wantsColor && printer.color;
  const doubleSided = bothSides && printer.doubleSided;
  const paper = printer.papers.includes(wantedPaper)
    ? wantedPaper
    : (printer.papers[0] ?? "a4");
  const counts = picked ? [picked.length] : documents.map(({ pages }) => pages);
  const sheets = counts.reduce(
    (sum, pages) => sum + sheetCount(pages, copies, doubleSided),
    0,
  );
  const wait = delay(printer);

  function print(target: Printer) {
    setError(null);
    startTransition(async () => {
      for (const document of documents) {
        const result = await createJob({
          documentId: document.id,
          printerId: target.id,
          options: {
            copies,
            color,
            doubleSided,
            paper,
            pages: picked ? range : null,
          },
        }).catch(() => ({
          ok: false as const,
          error: "We lost the connection. Try again.",
        }));
        if (!result.ok) {
          setError(result.error);
          return;
        }
        // What is in the queue must not be sent twice by another try.
        if (documents.length > 1) onRemove(document.id);
      }
      localStorage.setItem(LAST_PRINTER, target.id);
      onSent(`Sent to ${target.name}. ${plural(sheets, "sheet")} on the way.`);
    });
  }

  return (
    <section className="grid gap-10 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:gap-14">
      <div className="grid content-start gap-5">
        <Preview documents={documents} gray={!color} only={picked} />
        <ul className="grid">
          {documents.map((document) => (
            <li key={document.id} className="flex min-h-11 items-center gap-3">
              <span className="min-w-0 flex-1 truncate">{document.name}</span>
              <span className="shrink-0 text-[15px] text-muted">
                {plural(document.pages, "page")}
              </span>
              <button
                type="button"
                onClick={() => onRemove(document.id)}
                aria-label={`Remove ${document.name}`}
                className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-wash"
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
        <p className="flex flex-wrap gap-x-5 text-[15px]">
          <Button kind="quiet" onClick={onAddFromDevice}>
            Add from this device
          </Button>
          <Button kind="quiet" onClick={onAddFromDrive}>
            Add from the drive
          </Button>
        </p>
      </div>

      <form
        className="grid content-start gap-7"
        onSubmit={(event) => {
          event.preventDefault();
          print(printer);
        }}
      >
        <h1 className="text-3xl font-semibold tracking-tight">
          Ready to print
        </h1>

        <Choices
          legend="Printer"
          name="printer"
          value={printer.id}
          onChange={setPrinterId}
          options={printers.map(({ id, name }) => ({ value: id, label: name }))}
        />
        {wait ? <p className="-mt-4 text-[15px] text-muted">{wait}</p> : null}

        <div className="flex items-center justify-between gap-4">
          <span className="font-medium" id="copies">
            Copies
          </span>
          <div
            role="group"
            aria-labelledby="copies"
            className="flex items-center gap-1"
          >
            <Step
              label="One copy fewer"
              disabled={copies <= 1}
              onClick={() => setCopies(copies - 1)}
            >
              <Minus className="size-4" />
            </Step>
            <output className="w-10 text-center text-xl font-medium tabular-nums">
              {copies}
            </output>
            <Step
              label="One copy more"
              disabled={copies >= MAX_COPIES}
              onClick={() => setCopies(copies + 1)}
            >
              <Plus className="size-4" />
            </Step>
          </div>
        </div>

        {printer.color ? (
          <Choices
            legend="Ink"
            name="ink"
            value={color ? "color" : "gray"}
            onChange={(value) => setWantsColor(value === "color")}
            options={[
              { value: "color", label: "Colour" },
              { value: "gray", label: "Black and white" },
            ]}
          />
        ) : null}

        {printer.doubleSided ? (
          <Choices
            legend="Sides"
            name="sides"
            value={bothSides ? "both" : "one"}
            onChange={(value) => setBothSides(value === "both")}
            options={[
              { value: "one", label: "One side" },
              { value: "both", label: "Both sides" },
            ]}
          />
        ) : null}

        {single && only.pages > 1 ? (
          <div className="grid gap-3">
            <Choices
              legend="Pages"
              name="pages"
              value={somePages ? "some" : "all"}
              onChange={(value) => setSomePages(value === "some")}
              options={[
                { value: "all", label: `All ${only.pages}` },
                { value: "some", label: "Only some" },
              ]}
            />
            {somePages ? (
              <label className="grid gap-2">
                <span className="text-[15px] text-muted">
                  Type page numbers, like 1-3, 5
                </span>
                <input
                  value={range}
                  onChange={(event) => setRange(event.target.value)}
                  inputMode="text"
                  autoComplete="off"
                  aria-invalid={badRange}
                  className={inputClass}
                />
                {badRange ? (
                  <span role="alert" className="text-[15px] font-medium">
                    This document has pages 1 to {only.pages}.
                  </span>
                ) : null}
              </label>
            ) : null}
          </div>
        ) : null}

        {printer.papers.length > 1 ? (
          <label className="flex items-center justify-between gap-4">
            <span className="font-medium">Paper</span>
            <select
              value={paper}
              onChange={(event) => {
                const next = printer.papers.find(
                  (entry) => entry === event.target.value,
                );
                if (next) setWantedPaper(next);
              }}
              className={`${inputClass} w-auto max-w-60`}
            >
              {printer.papers.map((entry) => (
                <option key={entry} value={entry}>
                  {PAPERS[entry].label}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {error ? <Notice>{error}</Notice> : null}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-line pt-7">
          <Button
            type="submit"
            kind="primary"
            disabled={pending || incomplete}
            className="px-9 text-lg"
          >
            {pending ? "Sending…" : `Print ${plural(sheets, "sheet")}`}
          </Button>
          <Button kind="quiet" onClick={onClear} disabled={pending}>
            Start over
          </Button>
        </div>
      </form>
    </section>
  );
}

function Step({
  label,
  ...props
}: { label: string } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-label={label}
      className="grid size-12 place-items-center rounded-full border border-line hover:border-ink disabled:opacity-35 disabled:hover:border-line"
      {...props}
    />
  );
}

function Choices({
  legend,
  name,
  value,
  onChange,
  options,
}: {
  legend: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <fieldset>
      <legend className="mb-2.5 font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex min-h-12 cursor-pointer items-center rounded-full border border-line px-5 transition hover:border-ink has-checked:border-ink has-checked:bg-ink has-checked:text-paper has-focus-visible:outline-2 has-focus-visible:outline-offset-3 has-focus-visible:outline-ink"
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Every page that will come out, one at a time. */
function Preview({
  documents,
  gray,
  only,
}: {
  documents: PrintDocument[];
  gray: boolean;
  only: number[] | null;
}) {
  const pages = documents.flatMap(({ id, name, pages: count }) =>
    (only ?? Array.from({ length: count }, (_, index) => index + 1)).map(
      (page) => ({ id, name, page }),
    ),
  );
  const [wanted, setWanted] = useState(0);
  const [broken, setBroken] = useState<string | null>(null);
  const at = Math.min(wanted, pages.length - 1);
  const shown = pages[at];
  if (!shown) return null;
  const source = `/api/documents/${shown.id}/preview/${shown.page}`;

  return (
    <div className="grid gap-3 rounded-3xl bg-wash p-5 sm:p-8">
      <div className="grid h-80 place-items-center sm:h-105">
        {broken === source ? (
          <p className="text-muted">No preview for this page</p>
        ) : (
          <img
            key={source}
            src={source}
            alt={`Page ${shown.page} of ${shown.name}`}
            onError={() => setBroken(source)}
            className={`max-h-80 max-w-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.2),0_8px_24px_rgb(0_0_0/0.12)] sm:max-h-105 ${gray ? "grayscale" : ""}`}
          />
        )}
      </div>
      {pages.length > 1 ? (
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            aria-label="Previous page"
            disabled={at === 0}
            onClick={() => setWanted(at - 1)}
            className="grid size-11 place-items-center rounded-full hover:bg-line disabled:opacity-30"
          >
            <ChevronLeft className="size-5" />
          </button>
          <span className="text-[15px] tabular-nums">
            {at + 1} of {pages.length}
          </span>
          <button
            type="button"
            aria-label="Next page"
            disabled={at === pages.length - 1}
            onClick={() => setWanted(at + 1)}
            className="grid size-11 place-items-center rounded-full hover:bg-line disabled:opacity-30"
          >
            <ChevronRight className="size-5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
