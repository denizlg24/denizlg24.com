"use client";

import { type ReactNode, useDeferredValue, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Dialog } from "./dialog";
import { Button, Chip, Failure, Field } from "./ui";

export interface PickerOption {
  value: string;
  label: string;
  /** Beside the label: a count, or what a budget has left. */
  detail?: string;
  /** Filters this option answers to. */
  tags?: readonly string[];
  /** For ordering by most used. */
  used?: number;
}

/** Fewer than this fit on a screen without searching. */
const SEARCHABLE = 9;

export const folded = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

/** The choices, and how to narrow them down. Shared by one answer and many. */
export function useChoices<O extends PickerOption>(options: readonly O[]) {
  const [q, setQ] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [byUse, setByUse] = useState(false);
  const wanted = useDeferredValue(folded(q));
  const tags = [...new Set(options.flatMap((option) => option.tags ?? []))];
  const chosenTag = tag !== null && tags.includes(tag) ? tag : null;
  const shown = options.filter(
    (option) =>
      folded(option.label).includes(wanted) &&
      (chosenTag === null || option.tags?.includes(chosenTag)),
  );
  const long = options.length >= SEARCHABLE;
  const counted = options.some((option) => option.used !== undefined);
  const controls = long ? (
    <div className="grid gap-3 pb-4">
      <Field label="Search">
        <input
          data-focus
          type="search"
          className="control"
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
      </Field>
      {tags.length > 1 || counted ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          {tags.length > 1 ? (
            <fieldset className="flex flex-wrap gap-2">
              <legend className="sr-only">Show</legend>
              {[null, ...tags].map((each) => (
                <Chip
                  key={each ?? ""}
                  pressed={chosenTag === each}
                  onClick={() => setTag(each)}
                >
                  {each ?? "All"}
                </Chip>
              ))}
            </fieldset>
          ) : null}
          {counted ? (
            <Chip pressed={byUse} onClick={() => setByUse(!byUse)}>
              Most used first
            </Chip>
          ) : null}
        </div>
      ) : null}
    </div>
  ) : null;
  return {
    q: q.trim(),
    long,
    controls,
    shown: byUse
      ? shown.toSorted(
          (one, other) =>
            // "None" and "All" stay on top.
            Number(other.value === "") - Number(one.value === "") ||
            (other.used ?? 0) - (one.used ?? 0),
        )
      : shown,
  };
}

export function Picker({
  title,
  options,
  value,
  onPick,
  onAdd,
  addLabel = "Add",
  tall,
  onClose,
}: {
  title: string;
  options: readonly PickerOption[];
  value: string;
  onPick: (value: string) => void;
  /** Offers what was typed when nothing has that name. */
  onAdd?: (name: string) => void;
  addLabel?: string;
  /** Covers the dialog it was opened from. */
  tall: boolean;
  onClose: () => void;
}) {
  const { q, long, controls, shown } = useChoices(options);
  const [name, setName] = useState("");
  const taken = (text: string) =>
    options.some((option) => folded(option.label) === folded(text));
  // What is offered is exactly what is added.
  const typed = (long ? q : name).trim().slice(0, 60).trim();
  // On the body: Enter in here must not send the form this was opened from.
  return createPortal(
    <Dialog title={title} onClose={onClose} tall={tall || long}>
      {controls ? (
        <div className="sticky -top-3 z-10 -mt-3 bg-ground pt-3">
          {controls}
        </div>
      ) : null}
      <ul>
        {shown.map((option) => (
          <li key={option.value} className="border-b border-line">
            <button
              type="button"
              aria-current={option.value === value}
              onClick={() => onPick(option.value)}
              className={`flex min-h-[54px] w-full items-center justify-between gap-4 px-3 text-left text-[17px] font-semibold ${
                option.value === value
                  ? "bg-ink text-ground"
                  : "hover:bg-surface"
              }`}
            >
              {option.label}
              {option.detail ? (
                <span
                  className={`shrink-0 text-[15px] font-medium ${option.value === value ? "" : "text-muted"}`}
                >
                  {option.detail}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 && !(onAdd && typed) ? (
        <p role="status" className="py-4 text-muted">
          Nothing found
        </p>
      ) : null}
      {onAdd ? (
        <div className="flex flex-wrap items-end gap-3 pt-5">
          {long ? null : (
            <Field label="New" className="flex-1">
              <input
                className="control"
                maxLength={60}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          )}
          {!long || (typed && !taken(typed)) ? (
            <Button
              disabled={!typed || taken(typed)}
              onClick={() => onAdd(typed)}
            >
              {long ? `${addLabel} “${typed}”` : addLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Dialog>,
    document.body,
  );
}

/** A field whose answer comes from a list, opened as a dialog. */
export function PickerField({
  label,
  options,
  value,
  onChange,
  onAdd,
  shown,
  placeholder = "Choose",
  className,
}: {
  label: string;
  options: readonly PickerOption[];
  value: string;
  onChange: (value: string) => void;
  onAdd?: (name: string) => void;
  /** Instead of the chosen option's label. */
  shown?: ReactNode;
  placeholder?: string;
  className?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<{ nested: boolean } | null>(null);
  const close = () => setOpen(null);
  const answer =
    shown ?? options.find((option) => option.value === value)?.label;
  return (
    <>
      <Field label={label} className={className} says={answer ?? placeholder}>
        <button
          ref={button}
          type="button"
          aria-haspopup="dialog"
          className="control picker truncate text-left"
          onClick={() =>
            setOpen({ nested: button.current?.closest("dialog") != null })
          }
        >
          {answer ?? placeholder}
        </button>
      </Field>
      {open ? (
        <Picker
          title={label}
          options={options}
          value={value}
          tall={open.nested}
          onPick={(picked) => {
            onChange(picked);
            close();
          }}
          onAdd={
            onAdd
              ? (name) => {
                  onAdd(name);
                  close();
                }
              : undefined
          }
          onClose={close}
        />
      ) : null}
    </>
  );
}

export interface ManyOption extends PickerOption {
  disabled?: boolean;
}

/** Several answers from one list. What is ticked counts at once. */
export function ManyPickerField({
  label,
  options,
  chosen,
  onChange,
  onAdd,
  adding,
  addLabel = "Add",
  error,
}: {
  label: string;
  options: readonly ManyOption[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
  /** Calls `added` once it exists. */
  onAdd: (name: string, added: () => void) => void;
  adding: { isPending: boolean; error: Error | null };
  addLabel?: string;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const names = options
    .filter((option) => chosen.includes(option.value))
    .map((option) => option.label)
    .join(", ");
  return (
    <>
      <Field label={label} error={error} says={names || "Choose"}>
        <button
          type="button"
          aria-haspopup="dialog"
          className="control picker truncate text-left"
          onClick={() => setOpen(true)}
        >
          {names || "Choose"}
        </button>
      </Field>
      {open ? (
        <ManyPicker
          {...{ options, chosen, onChange, onAdd, adding, addLabel }}
          title={label}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function ManyPicker({
  title,
  options,
  chosen,
  onChange,
  onAdd,
  adding,
  addLabel,
  onClose,
}: {
  title: string;
  options: readonly ManyOption[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
  onAdd: (name: string, added: () => void) => void;
  adding: { isPending: boolean; error: Error | null };
  addLabel: string;
  onClose: () => void;
}) {
  const { controls, shown } = useChoices(options);
  const [name, setName] = useState("");
  const typed = name.trim();
  const taken = options.some(
    (option) => folded(option.label) === folded(typed),
  );
  const ready = typed !== "" && !taken && !adding.isPending;
  const add = () => onAdd(typed, () => setName(""));
  return createPortal(
    <Dialog
      title={title}
      onClose={onClose}
      tall
      footer={
        <>
          <Button kind="primary" onClick={onClose}>
            Done
          </Button>
          {chosen.length > 0 ? (
            <span className="text-muted">{chosen.length} chosen</span>
          ) : null}
        </>
      }
    >
      {controls ? (
        <div className="sticky -top-3 z-10 -mt-3 bg-ground pt-3">
          {controls}
        </div>
      ) : null}
      <ul>
        {shown.map((option) => (
          <li key={option.value} className="border-b border-line">
            <label
              className={`flex min-h-[54px] items-center gap-3 px-3 text-[17px] font-semibold ${option.disabled ? "text-muted" : "hover:bg-surface"}`}
            >
              <input
                type="checkbox"
                disabled={option.disabled}
                checked={chosen.includes(option.value)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...chosen, option.value]
                      : chosen.filter((value) => value !== option.value),
                  )
                }
              />
              <span className="flex-1">{option.label}</span>
              {option.detail ? (
                <span className="shrink-0 text-[15px] font-medium text-muted">
                  {option.detail}
                </span>
              ) : null}
            </label>
          </li>
        ))}
      </ul>
      {shown.length === 0 ? (
        <p role="status" className="py-4 text-muted">
          Nothing found
        </p>
      ) : null}
      <div className="flex items-end gap-2 pt-5 md:max-w-md">
        <Field label={addLabel} className="flex-1">
          <input
            className="control"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && ready) add();
            }}
          />
        </Field>
        <Button disabled={!ready} onClick={add}>
          Add
        </Button>
      </div>
      <Failure error={adding.error} />
    </Dialog>,
    document.body,
  );
}
