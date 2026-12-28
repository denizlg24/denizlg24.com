"use client";

import {
  type ComponentProps,
  cloneElement,
  type ReactElement,
  type ReactNode,
  useId,
} from "react";

import { explain } from "@/lib/client/api";
import { type ButtonKind, buttonClass } from "./button-class";

/** For a field somebody just asked for: `ref={focusNow}`. */
export function focusNow(element: HTMLElement | null) {
  element?.focus();
}

export function Button({
  kind,
  className = "",
  type = "button",
  ...props
}: ComponentProps<"button"> & { kind?: ButtonKind }) {
  return (
    <button
      type={type}
      className={`${buttonClass(kind)} ${className}`}
      {...props}
    />
  );
}

/** "Add payment" with room, plain "Add" on a phone. */
export function AddButton({
  what,
  onClick,
}: {
  what: string;
  onClick: () => void;
}) {
  return (
    <Button
      onClick={onClick}
      className="max-md:min-h-11! max-md:border-0 max-md:px-0! max-md:underline max-md:decoration-before max-md:underline-offset-[3px]"
    >
      Add<span className="max-md:sr-only">&nbsp;{what}</span>
    </Button>
  );
}

/** A label over its control, which takes the id that ties them together. */
export function Field({
  label,
  hint,
  error,
  says,
  className = "",
  children,
}: {
  label: string;
  /** What a button shows, which its label would otherwise hide. */
  says?: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  className?: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-[5px] block text-sm text-muted">
        {label}
        {says ? <span className="sr-only">, {says}</span> : null}
      </label>
      {cloneElement(children, { id })}
      {error ? (
        <p role="alert" className="mt-1.5 text-sm font-medium text-over">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1.5 text-sm text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export function Group({
  legend,
  children,
}: {
  legend: string;
  children: ReactNode;
}) {
  return (
    <fieldset>
      <legend className="mb-2.5 text-[17px] font-bold">{legend}</legend>
      <div className="flex flex-wrap gap-2">{children}</div>
    </fieldset>
  );
}

export function Chip({
  pressed,
  className = "",
  ...props
}: ComponentProps<"button"> & { pressed: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={`min-h-11 shrink-0 rounded-[6px] border px-[15px] text-left text-[15px] font-semibold disabled:cursor-default disabled:opacity-45 ${
        pressed
          ? "border-ink bg-ink text-ground"
          : "border-before hover:border-ink"
      } ${className}`}
      {...props}
    />
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  hideLabel = false,
  note,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  hideLabel?: boolean;
  note?: string;
}) {
  const id = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={id}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex min-h-11 items-center justify-between gap-4 text-left disabled:cursor-default disabled:opacity-45 ${hideLabel ? "" : "w-full"}`}
    >
      <span id={id} className={hideLabel ? "sr-only" : "font-medium"}>
        {label}
        {note ? (
          <span className="block text-sm font-normal text-muted">{note}</span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className={`relative h-[26px] w-[46px] shrink-0 rounded-full transition-colors ${checked ? "bg-primary" : "bg-before"}`}
      >
        <span
          className={`absolute top-[3px] left-[3px] size-5 rounded-full bg-ground transition-transform ${checked ? "translate-x-5" : ""}`}
        />
      </span>
    </button>
  );
}

export function Failure({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="font-medium text-over">
      {explain(error)}
    </p>
  );
}

/** One line and the thing to do about it. */
export function Empty({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-4 py-3">
      <p className="text-[17px] font-medium">{children}</p>
      {action}
    </div>
  );
}

/** Only seen when a page was opened without its data: a failed first read. */
export function Waiting({
  error,
  retry,
}: {
  error: Error | null;
  retry: () => void;
}) {
  if (error) {
    return (
      <Empty action={<Button onClick={retry}>Try again</Button>}>
        {explain(error)}
      </Empty>
    );
  }
  return (
    <div role="status" aria-label="Loading" className="grid gap-4 py-2">
      <div className="h-14 w-56 rounded-[6px] bg-surface" />
      <div className="h-40 rounded-[6px] bg-surface" />
    </div>
  );
}

export function SectionHead({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
      <h2 className="text-[19px] font-bold">{title}</h2>
      {children}
    </div>
  );
}

/** Asks once more, in place, before something that cannot be undone. */
export function Confirm({
  label,
  question,
  yes,
  open,
  setOpen,
  onYes,
  pending,
}: {
  label: string;
  question: string;
  yes: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  onYes: () => void;
  pending: boolean;
}) {
  if (!open) {
    return (
      <Button kind="quiet" className="text-over" onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <p className="font-medium">{question}</p>
      <Button kind="danger" onClick={onYes} disabled={pending} ref={focusNow}>
        {yes}
      </Button>
      <Button kind="quiet" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </div>
  );
}

export function BackIcon() {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 5l-7 7 7 7" />
    </svg>
  );
}
