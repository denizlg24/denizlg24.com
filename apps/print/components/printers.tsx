"use client";

import { type FormEvent, useState, useTransition } from "react";

import {
  addPrinter,
  type PrinterSuggestion,
  pausePrinter,
  printTestPage,
  removePrinter,
  renamePrinter,
  searchPrinters,
} from "@/app/actions";
import type { ActionResult, Overview, Printer } from "@/lib/contract";
import { Button, inputClass, Notice, PrinterDrawing } from "./ui";
import { useOverview } from "./use-overview";

const LOST = {
  ok: false,
  error: "We lost the connection. Try again.",
} as const;

export function Printers({ initial }: { initial: Overview }) {
  const { overview, refresh } = useOverview(initial);
  const { printers } = overview;
  return (
    <div className="grid gap-14">
      <section className="grid gap-6">
        <h1 className="text-4xl font-semibold tracking-tight">Printers</h1>
        {printers.length > 0 ? (
          <ul className="divide-y divide-line border-y border-line">
            {printers.map((printer) => (
              <PrinterRow
                key={printer.id}
                printer={printer}
                onChange={refresh}
              />
            ))}
          </ul>
        ) : (
          <p className="text-lg text-muted">
            There are none yet. Add the first one below and the whole family can
            use it.
          </p>
        )}
      </section>
      <AddPrinter onAdded={refresh} />
    </div>
  );
}

function condition(printer: Printer): string {
  if (printer.paused) return "Paused";
  if (!printer.online) return "Switched off or asleep";
  return printer.problems[0] ?? "Ready";
}

function PrinterRow({
  printer,
  onChange,
}: {
  printer: Printer;
  onChange: () => Promise<void>;
}) {
  const [mode, setMode] = useState<"rename" | "remove" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const act = (work: () => Promise<ActionResult>, success?: string) =>
    startTransition(async () => {
      setMessage(null);
      const result = await work().catch(() => LOST);
      setError(result.ok ? null : result.error);
      if (result.ok) {
        setMode(null);
        setMessage(success ?? null);
      }
      await onChange();
    });

  const can = [
    printer.color ? "Colour" : "Black and white",
    ...(printer.doubleSided ? ["both sides"] : []),
  ].join(", ");

  return (
    <li className="grid gap-4 py-6">
      <div className="flex items-start gap-5">
        <PrinterDrawing
          className={`w-16 shrink-0 ${printer.online && !printer.paused ? "" : "opacity-35"}`}
        />
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-semibold break-words">{printer.name}</h2>
          <p className="font-medium">{condition(printer)}</p>
          {printer.online
            ? printer.warnings.map((warning) => (
                <p key={warning} className="text-[15px]">
                  {warning}
                </p>
              ))
            : null}
          <p className="text-[15px] text-muted">
            {can}
            {printer.model ? ` · ${printer.model}` : ""} · {printer.address}
            {printer.addedBy ? ` · added by ${printer.addedBy}` : ""}
          </p>
          {printer.supplies.length > 0 ? (
            <dl className="mt-3 grid max-w-sm gap-1.5 text-[15px]">
              {printer.supplies.map(({ name, level }) => (
                <div key={name} className="flex items-center gap-3">
                  <dt className="w-32 truncate text-muted">{name}</dt>
                  <dd className="flex flex-1 items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="h-1.5 flex-1 overflow-hidden rounded-full bg-line"
                    >
                      <span
                        className="block h-full bg-ink"
                        style={{ width: `${level}%` }}
                      />
                    </span>
                    <span className="w-10 text-right tabular-nums">
                      {level}%
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </div>
      {error ? <Notice>{error}</Notice> : null}
      {message ? (
        <p role="status" className="font-medium">
          {message}
        </p>
      ) : null}
      {mode === "rename" ? (
        <form
          className="flex flex-wrap gap-3"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get("name"));
            act(() => renamePrinter(printer.id, name));
          }}
        >
          <input
            name="name"
            aria-label="Printer name"
            defaultValue={printer.name}
            required
            maxLength={60}
            className={`${inputClass} max-w-72 flex-1`}
          />
          <Button type="submit" kind="primary" disabled={pending}>
            Save
          </Button>
          <Button kind="quiet" onClick={() => setMode(null)}>
            Cancel
          </Button>
        </form>
      ) : mode === "remove" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="basis-full">
            Remove {printer.name}? Nobody can print to it until it is added
            again.
          </p>
          <Button
            kind="primary"
            disabled={pending}
            onClick={() => act(() => removePrinter(printer.id))}
          >
            Remove it
          </Button>
          <Button kind="quiet" onClick={() => setMode(null)}>
            Keep it
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-x-5 text-[15px]">
          <Button
            kind="quiet"
            disabled={pending}
            onClick={() =>
              act(() => printTestPage(printer.id), "A test page is on its way.")
            }
          >
            Print a test page
          </Button>
          {printer.canManage ? (
            <>
              <Button
                kind="quiet"
                disabled={pending}
                onClick={() =>
                  act(() => pausePrinter(printer.id, !printer.paused))
                }
              >
                {printer.paused ? "Resume" : "Pause"}
              </Button>
              <Button kind="quiet" onClick={() => setMode("rename")}>
                Rename
              </Button>
              <Button kind="quiet" onClick={() => setMode("remove")}>
                Remove
              </Button>
            </>
          ) : null}
        </div>
      )}
    </li>
  );
}

function AddPrinter({ onAdded }: { onAdded: () => Promise<void> }) {
  const [found, setFound] = useState<PrinterSuggestion[] | null>(null);
  const [chosen, setChosen] = useState<PrinterSuggestion | null>(null);
  const [manual, setManual] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const [adding, startAdding] = useTransition();

  const search = () =>
    startSearch(async () => {
      setError(null);
      setChosen(null);
      setManual(false);
      const result = await searchPrinters().catch(() => LOST);
      if (result.ok) setFound(result.value);
      else setError(result.error);
    });

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const address = chosen?.address ?? String(form.get("address"));
    const name = String(form.get("name"));
    startAdding(async () => {
      const result = await addPrinter(address, name).catch(() => LOST);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setFound(null);
      setChosen(null);
      setManual(false);
      await onAdded();
    });
  }

  const naming = chosen !== null || manual;
  return (
    <section className="grid justify-items-start gap-5">
      <h2 className="text-2xl font-semibold tracking-tight">Add a printer</h2>
      <p className="max-w-prose text-muted">
        Switch it on and connect it to the home Wi‑Fi using its own screen or
        app. Then let us find it.
      </p>
      {error ? <Notice>{error}</Notice> : null}
      {searching ? (
        <p role="status" className="flex items-center gap-4 text-lg">
          <PrinterDrawing feeding className="w-14" />
          Looking around the home network…
        </p>
      ) : null}
      {!searching && !naming && found ? (
        found.length > 0 ? (
          <ul className="w-full divide-y divide-line border-y border-line">
            {found.map((printer) => (
              <li
                key={printer.address}
                className="flex min-h-18 items-center gap-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{printer.model}</p>
                  <p className="text-[15px] text-muted">{printer.address}</p>
                </div>
                {printer.added ? (
                  <span className="text-muted">Already added</span>
                ) : (
                  <Button onClick={() => setChosen(printer)}>Add</Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="max-w-prose font-medium">
            We didn’t find any. Check that the printer is on, wake it by
            touching its screen, and look again.
          </p>
        )
      ) : null}
      {naming && !searching ? (
        <form onSubmit={add} className="grid w-full max-w-md gap-5">
          {chosen ? (
            <p className="text-lg font-medium">{chosen.model}</p>
          ) : (
            <label className="grid gap-2">
              <span className="font-medium">Printer’s address</span>
              <span className="text-[15px] text-muted">
                Its network settings show this as the IP address.
              </span>
              <input
                name="address"
                required
                autoComplete="off"
                placeholder="192.168.1.40"
                className={inputClass}
              />
            </label>
          )}
          <label className="grid gap-2">
            <span className="font-medium">What should we call it?</span>
            <input
              name="name"
              required
              maxLength={60}
              autoComplete="off"
              placeholder="Living room printer"
              className={inputClass}
            />
          </label>
          <div className="flex flex-wrap items-center gap-4">
            <Button type="submit" kind="primary" disabled={adding}>
              {adding ? "Checking it…" : "Add printer"}
            </Button>
            <Button
              kind="quiet"
              disabled={adding}
              onClick={() => {
                setChosen(null);
                setManual(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {!naming && !searching ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Button kind="primary" onClick={search}>
            {found ? "Look again" : "Find printers"}
          </Button>
          <Button
            kind="quiet"
            onClick={() => {
              setError(null);
              setManual(true);
            }}
          >
            Type its address instead
          </Button>
        </div>
      ) : null}
    </section>
  );
}
