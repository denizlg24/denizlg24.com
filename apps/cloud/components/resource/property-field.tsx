"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Button } from "@repo/ui/button";
import { DatePicker } from "@repo/ui/date-picker";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { CodeBlock, CopyInline } from "@/components/console/code-block";
import { Combobox, type ComboboxOption } from "@/components/console/combobox";
import { InlineEdit } from "@/components/console/inline-edit";
import { useNow } from "@/components/console/use-now";
import { stableJson } from "@/lib/console/diff";
import {
  draftText,
  type FieldSpec,
  parseDraft,
  patchAtPath,
  valueAtPath,
} from "@/lib/console/fields";
import { shortAge } from "@/lib/console/format";
import { resourceHref } from "@/lib/console/routes";
import { dateToInstant, instantToDate } from "@/lib/console/secret-state";
import { usePlan, useResourceEdit } from "./edit-context";
import { canApply, PlanView } from "./plan-view";
import type { ProposedChange } from "./writers";

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const INLINE_JSON_MAX = 48;

/** A read-only property value: ids link, instants read as dates, null is a dash. */
export function PropertyValue({ value }: { value: unknown }) {
  const now = useNow();
  if (value === null || value === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  if (typeof value === "string") {
    const href = value.startsWith("/resourceGroups/")
      ? resourceHref(value)
      : null;
    if (href) {
      return (
        <CopyInline value={value} label="Copy id">
          <Link href={href} className="font-mono text-xs hover:underline">
            {value.split("/").at(-1)}
          </Link>
        </CopyInline>
      );
    }
    if (ISO_INSTANT.test(value)) {
      return (
        <time
          dateTime={value}
          title={value}
          className="text-[13px] tabular-nums"
        >
          {new Date(value).toLocaleDateString(undefined, {
            year: "numeric",
            month: "short",
            day: "numeric",
          })}{" "}
          <span className="text-xs text-muted-foreground">
            {shortAge(value, now)}
          </span>
        </time>
      );
    }
    return <span className="font-mono text-xs break-words">{value}</span>;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return (
      <span className="font-mono text-xs tabular-nums">{String(value)}</span>
    );
  }
  const compact = JSON.stringify(value);
  if (compact.length <= INLINE_JSON_MAX) {
    return <span className="font-mono text-xs break-words">{compact}</span>;
  }
  return (
    <CodeBlock
      code={JSON.stringify(value, null, 2)}
      language="json"
      maxHeight="max-h-48"
      className="my-1"
    />
  );
}

/**
 * A staged value for the controls that pick rather than type (switch, list,
 * date): the pick is previewed with the what-if and waits for Apply.
 */
export function StagedPick({
  change,
  onDone,
  onPendingChange,
}: {
  change: ProposedChange;
  onDone: () => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const { writer, apply } = useResourceEdit();
  const plan = usePlan(writer, change);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    onPendingChange?.(pending);
  }, [pending, onPendingChange]);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <div className="mt-1 mb-1.5 flex min-w-0 flex-col gap-1.5 border-l-2 border-border pl-2.5">
      <PlanView state={plan} />
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          disabled={!canApply(plan) || pending}
          onClick={async () => {
            setPending(true);
            setFailure(null);
            try {
              await apply(change);
              onDone();
            } catch (error) {
              setFailure(errorMessage(error));
            } finally {
              setPending(false);
            }
          }}
        >
          Apply
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

const TRIGGER =
  "-mx-1.5 inline-flex min-h-7 max-w-full items-center gap-1 rounded-md px-1.5 text-left font-mono text-xs text-accent-strong transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:outline-none";

/**
 * One editable property: types in place, picks in place, always previewed.
 * `options` turns a text field into a pick over those values (with marks).
 */
export function PropertyField({
  field,
  options: choices,
}: {
  field: FieldSpec;
  options?: readonly ComboboxOption[];
}) {
  const { resource, writer, apply } = useResourceEdit();
  const current = valueAtPath(resource.properties, field.path);
  const [picked, setPicked] = useState<{ value: unknown } | null>(null);
  const [typed, setTyped] = useState<ProposedChange | null>(null);
  const plan = usePlan(writer, typed);
  const label = field.path.join(".");

  const stage = (value: unknown) => {
    setPicked(stableJson(value) === stableJson(current) ? null : { value });
  };
  const pickChange: ProposedChange | null = picked
    ? { properties: patchAtPath(resource.properties, field.path, picked.value) }
    : null;
  const staged = pickChange ? (
    <StagedPick change={pickChange} onDone={() => setPicked(null)} />
  ) : null;
  const shown = picked ? picked.value : current;

  if (!writer) return <PropertyValue value={current} />;

  const kind = choices ? "enum" : field.input.kind;
  const nullable = "nullable" in field.input && field.input.nullable;
  switch (kind) {
    case "boolean": {
      const checked = shown === true;
      return (
        <div className="flex min-w-0 flex-col">
          <div className="flex min-h-7 items-center gap-2">
            <Switch
              size="sm"
              checked={checked}
              aria-label={label}
              onCheckedChange={(next) => stage(next)}
            />
            <span className="font-mono text-xs text-muted-foreground">
              {String(checked)}
            </span>
          </div>
          {staged}
        </div>
      );
    }
    case "enum": {
      const options: ComboboxOption[] = [
        ...(nullable ? [{ value: "", label: "—" }] : []),
        ...(choices ??
          (field.input.kind === "enum" ? field.input.options : []).map(
            (option) => ({ value: option, label: option }),
          )),
      ];
      const text = draftText(shown);
      const chosen = options.find((option) => option.value === text);
      return (
        <div className="flex min-w-0 flex-col">
          <Combobox
            options={options}
            value={[text]}
            onChange={([next = ""]) => stage(next === "" ? null : next)}
            placeholder={label}
            trigger={
              <button
                type="button"
                aria-label={`Edit ${label}`}
                className={cn(TRIGGER, "w-fit")}
              >
                {text ? (
                  <>
                    {chosen?.icon}
                    {choices ? (chosen?.label ?? text) : text}
                  </>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
                <ChevronDown aria-hidden className="size-3 opacity-50" />
              </button>
            }
          />
          {staged}
        </div>
      );
    }
    case "date": {
      const day = instantToDate(typeof shown === "string" ? shown : null);
      return (
        <div className="flex min-w-0 flex-col">
          <div className="w-52">
            <DatePicker
              value={day}
              clearable={nullable}
              aria-label={label}
              placeholder="—"
              className="h-7 w-48 border-transparent bg-transparent px-1.5 text-xs shadow-none hover:bg-surface"
              onValueChange={(next) => {
                const instant = dateToInstant(next);
                // Keep the time of day a value already had when only the day moves.
                stage(
                  instant !== null &&
                    typeof current === "string" &&
                    instantToDate(current) === next
                    ? current
                    : instant,
                );
              }}
            />
          </div>
          {staged}
        </div>
      );
    }
    default: {
      const value = draftText(current);
      return (
        <InlineEdit
          value={value}
          label={label}
          mono
          className="max-w-sm"
          inputMode={field.input.kind === "number" ? "decimal" : "text"}
          validate={(draft) => {
            const result = parseDraft(field, draft);
            return result.ok ? null : result.message;
          }}
          onDraftChange={(draft) => {
            if (draft === null || draft === value) {
              setTyped(null);
              return;
            }
            const result = parseDraft(field, draft);
            setTyped(
              result.ok
                ? {
                    properties: patchAtPath(
                      resource.properties,
                      field.path,
                      result.value,
                    ),
                  }
                : null,
            );
          }}
          preview={<PlanView state={plan} />}
          ready={canApply(plan)}
          onCommit={async () => {
            if (typed) await apply(typed);
          }}
        />
      );
    }
  }
}
